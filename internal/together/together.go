// Package together implements Watch Together: ephemeral, in-memory rooms that keep several
// participants' players on the same media timeline.
//
// The room never touches media delivery. Every participant negotiates their own playback plan
// (Direct Play, remux or transcode) through the normal playback endpoint, so library ACLs and
// content-rating caps are enforced per person. The room only owns a shared clock: the item,
// whether it is playing, and the position at a given server time. Clients steer their own player
// toward that timeline and report readiness through heartbeats, which lets the room pause
// everyone while somebody buffers.
package together

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// Room playback states.
const (
	// StateLobby is a room that hasn't started yet: members gather (and load the media) until
	// everyone presses Start, or the host starts it anyway.
	StateLobby   = "lobby"
	StatePlaying = "playing"
	StatePaused  = "paused"
	// StateWaiting means the room wants to play but is holding until every participant is ready
	// (after a seek, an item change, a stall or a new arrival).
	StateWaiting = "waiting"
)

// Member statuses reported by clients. StatusAway is derived by the server.
const (
	StatusLoading   = "loading"
	StatusReady     = "ready"
	StatusBuffering = "buffering"
	StatusAway      = "away"
)

// Control modes.
const (
	ControlEveryone = "everyone"
	ControlHost     = "host"
)

// Control actions.
const (
	ActionPlay    = "play"
	ActionPause   = "pause"
	ActionSeek    = "seek"
	ActionSetItem = "set_item"
	// ActionStall is recorded (never requested) when the room pauses for a buffering member.
	ActionStall = "stall"
	// ActionResume is recorded (never requested) when a waiting room starts playing.
	ActionResume = "resume"
	// ActionReady and ActionUnready are a member's "I'm ready to start" vote in the lobby. Any
	// member may vote, whatever the control mode.
	ActionReady   = "ready"
	ActionUnready = "unready"
	// ActionStart starts a lobby now, without waiting for every vote (host only). It is also
	// recorded when the last vote starts the room.
	ActionStart = "start"
)

// Close reasons delivered to subscribers.
const (
	CloseRoomEnded = "room_ended"
	CloseLeft      = "left"
	CloseRemoved   = "removed"
	// CloseReplaced ends an older stream when the same session opens too many.
	CloseReplaced = "replaced"
)

var (
	ErrDisabled        = errors.New("together: watch together is disabled")
	ErrNotFound        = errors.New("together: room not found")
	ErrNotMember       = errors.New("together: not a member of this room")
	ErrNotPermitted    = errors.New("together: action not permitted")
	ErrConflict        = errors.New("together: room state changed")
	ErrRoomFull        = errors.New("together: room is full")
	ErrRoomLocked      = errors.New("together: room is locked")
	ErrTooManyRooms    = errors.New("together: too many active rooms")
	ErrInvalid         = errors.New("together: invalid request")
	ErrItemUnavailable = errors.New("together: item is unavailable to this user")
)

// Timing parameters. Variables so tests can reason about them by name.
var (
	// leadPlay delays the shared start of a plain play so every client starts on the same tick.
	leadPlay = 500 * time.Millisecond
	// leadResume is the countdown after a waiting room becomes ready.
	leadResume = 1500 * time.Millisecond
	// leadNoWait is used when the room doesn't wait for slow participants.
	leadNoWait = time.Second
	// stallGrace is how long a member may buffer before the room pauses for them.
	stallGrace = 1500 * time.Millisecond
	// maxWait caps how long a waiting room holds for not-ready members before excusing them.
	maxWait = 20 * time.Second
	// awayAfter marks a member away (and non-blocking) after this long without a heartbeat.
	awayAfter = 10 * time.Second
	// removeAfter drops a member without heartbeats or live event streams.
	removeAfter = 60 * time.Second
	// pauseSnap bounds how far a pause may move the timeline to the pauser's reported frame.
	pauseSnapMS int64 = 2000
)

const (
	defaultMaxParticipants = 8
	minMaxParticipants     = 2
	maxMaxParticipants     = 16
	maxRooms               = 64
	maxSubsPerMember       = 4
	codeLength             = 6
	// codeAlphabet omits look-alike characters (0/O, 1/I/L).
	codeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
)

// WatchTogetherConfig holds the admin-controlled settings.
type WatchTogetherConfig struct {
	Enabled         bool `json:"enabled"`
	MaxParticipants int  `json:"max_participants" minimum:"2" maximum:"16"`
}

// DefaultConfig returns the out-of-the-box settings: enabled, up to 8 participants.
func DefaultConfig() WatchTogetherConfig {
	return WatchTogetherConfig{Enabled: true, MaxParticipants: defaultMaxParticipants}
}

// Validate checks bounds.
func (c WatchTogetherConfig) Validate() error {
	if c.MaxParticipants < minMaxParticipants || c.MaxParticipants > maxMaxParticipants {
		return ErrInvalid
	}
	return nil
}

// ItemInfo is what the room needs to know about a media item.
type ItemInfo struct {
	DurationMS int64
}

// AccessFunc reports whether user may play itemID. It returns ErrItemUnavailable (or any
// error) when the user cannot.
type AccessFunc func(ctx context.Context, user store.User, itemID string) (ItemInfo, error)

// Participant identifies a signed-in client session.
type Participant struct {
	SessionID   string
	User        store.User
	AvatarURL   string
	HouseholdID string
}

// RoomMember is a member as other participants see it.
type RoomMember struct {
	ID          string `json:"id"`
	UserID      string `json:"user_id"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	AvatarIcon  string `json:"avatar_icon,omitempty"`
	IsHost      bool   `json:"is_host"`
	Status      string `json:"status" enum:"loading,ready,buffering,away"`
	CanWatch    bool   `json:"can_watch"`
	// StartReady is the member's lobby vote ("ready to start"). Cleared once the room starts.
	StartReady bool `json:"start_ready"`
	// PlaybackFailed is true while this member's player has given up on the item. A started room
	// doesn't wait for them.
	PlaybackFailed bool      `json:"playback_failed,omitempty"`
	PositionMS     int64     `json:"position_ms"`
	JoinedAt       time.Time `json:"joined_at"`
}

// RoomAction describes the most recent change to the room's playback, for "Sam paused" toasts.
type RoomAction struct {
	Kind        string    `json:"kind" enum:"play,pause,seek,set_item,stall,resume,ready,unready,start"`
	MemberID    string    `json:"member_id,omitempty"`
	DisplayName string    `json:"display_name,omitempty"`
	PositionMS  int64     `json:"position_ms"`
	At          time.Time `json:"at"`
}

// RoomState is the full room state. Every update carries a complete snapshot, so a client that
// misses one is corrected by the next.
type RoomState struct {
	ID   string `json:"id"`
	Code string `json:"code"`
	// Seq increments on every playback-state change; controls may pass it as base_seq.
	Seq uint64 `json:"seq"`
	// Epoch increments on every timeline discontinuity (seek, item change). Members report the
	// epoch they have synced to; only members on the current epoch count as ready.
	Epoch  uint64 `json:"epoch"`
	ItemID string `json:"item_id"`
	State  string `json:"state" enum:"lobby,playing,paused,waiting"`
	// PositionMS is the media position at AnchorServerTimeMS. While playing, the expected
	// position is PositionMS + max(0, now - AnchorServerTimeMS). An anchor in the future is a
	// synchronized start: hold at PositionMS until then.
	PositionMS         int64        `json:"position_ms"`
	AnchorServerTimeMS int64        `json:"anchor_server_time_ms"`
	ServerTimeMS       int64        `json:"server_time_ms"`
	DurationMS         int64        `json:"duration_ms,omitempty"`
	ControlMode        string       `json:"control_mode" enum:"everyone,host"`
	WaitForAll         bool         `json:"wait_for_all"`
	Locked             bool         `json:"locked"`
	HostMemberID       string       `json:"host_member_id"`
	MaxParticipants    int          `json:"max_participants"`
	Members            []RoomMember `json:"members"`
	// Invited lists people invited who haven't joined or declined yet.
	Invited    []RoomInvitee `json:"invited"`
	LastAction *RoomAction   `json:"last_action,omitempty"`
	CreatedAt  time.Time     `json:"created_at"`
}

// RoomSummary is a joinable room as listed for a household member.
type RoomSummary struct {
	ID              string `json:"id"`
	Code            string `json:"code"`
	ItemID          string `json:"item_id"`
	State           string `json:"state" enum:"lobby,playing,paused,waiting"`
	HostDisplayName string `json:"host_display_name"`
	MemberCount     int    `json:"member_count"`
}

// CreateOptions configures a new room.
type CreateOptions struct {
	ItemID          string
	StartPositionMS int64
	ControlMode     string
	WaitForAll      *bool
}

// Control is a playback command from a member.
type Control struct {
	Action     string
	PositionMS *int64
	ItemID     string
	BaseSeq    uint64
}

// Heartbeat is a member's periodic report.
type Heartbeat struct {
	Status     string
	PositionMS int64
	Epoch      uint64
	// PlaybackFailed says the player has stopped with an error and is not trying any more.
	PlaybackFailed bool
}

// HeartbeatAck lets the client estimate clock offset and spot missed updates.
type HeartbeatAck struct {
	ServerTimeMS int64  `json:"server_time_ms"`
	Seq          uint64 `json:"seq"`
	Epoch        uint64 `json:"epoch"`
}

// Settings are host-only room options. Nil fields are unchanged.
type Settings struct {
	ControlMode *string
	WaitForAll  *bool
	Locked      *bool
}

// Options configures a Manager.
type Options struct {
	Access AccessFunc
	Now    func() time.Time
	// TickInterval drives timeouts and transitions; 0 means 250ms, negative disables the
	// background loop (tests call Tick directly).
	TickInterval time.Duration
	// OnInvitesChanged is told (asynchronously) which users' pending invites changed, so they
	// can be notified to refresh.
	OnInvitesChanged func(userIDs []string)
}

// Manager owns all rooms. A single mutex guards everything: rooms are few and small, and
// holding one lock keeps transitions atomic.
type Manager struct {
	access    AccessFunc
	now       func() time.Time
	onInvites func(userIDs []string)

	mu        sync.Mutex
	cfg       WatchTogetherConfig
	rooms     map[string]*room
	byCode    map[string]*room
	bySession map[string]*room
	closed    bool
	stop      chan struct{}
	stopOnce  sync.Once
}

type room struct {
	id           string
	code         string
	createdAt    time.Time
	seq          uint64
	epoch        uint64
	itemID       string
	durationMS   int64
	state        string
	positionMS   int64
	anchor       time.Time
	waitingSince time.Time
	controlMode  string
	waitForAll   bool
	locked       bool
	hostID       string
	members      map[string]*member
	lastAction   *RoomAction
	subs         map[*Subscription]struct{}
	// invites are pending invitations by invitee user ID.
	invites map[string]*invite
}

type member struct {
	id          string
	p           Participant
	joinedAt    time.Time
	lastSeen    time.Time
	status      string
	statusSince time.Time
	epoch       uint64
	positionMS  int64
	canWatch    bool
	excused     bool
	startReady  bool
	failed      bool
	// awayShown records that the derived "away" status has been published.
	awayShown bool
	conns     int
}

// Subscription streams snapshots to one connected client.
type Subscription struct {
	m         *Manager
	roomID    string
	sessionID string
	ch        chan RoomState
	done      chan struct{}
	reason    string
	closeOnce sync.Once
}

// Updates delivers the latest snapshot. It holds at most one pending snapshot: a slow reader
// skips intermediate states and gets the newest.
func (s *Subscription) Updates() <-chan RoomState { return s.ch }

// Done is closed when the subscriber should disconnect.
func (s *Subscription) Done() <-chan struct{} { return s.done }

// Reason explains why Done closed (empty for a plain unsubscribe).
func (s *Subscription) Reason() string {
	s.m.mu.Lock()
	defer s.m.mu.Unlock()
	return s.reason
}

// Close unsubscribes.
func (s *Subscription) Close() {
	s.m.mu.Lock()
	defer s.m.mu.Unlock()
	if r := s.m.rooms[s.roomID]; r != nil {
		if _, ok := r.subs[s]; ok {
			delete(r.subs, s)
			for _, mb := range r.members {
				if mb.p.SessionID == s.sessionID && mb.conns > 0 {
					mb.conns--
				}
			}
		}
	}
	s.closeLocked("")
}

func (s *Subscription) closeLocked(reason string) {
	s.closeOnce.Do(func() {
		s.reason = reason
		close(s.done)
	})
}

func (s *Subscription) push(snap RoomState) {
	select {
	case <-s.ch:
	default:
	}
	select {
	case s.ch <- snap:
	default:
	}
}

// NewManager creates a Manager. The background loop stops when ctx is done or Close is called.
func NewManager(ctx context.Context, opts Options) *Manager {
	m := &Manager{
		access:    opts.Access,
		now:       opts.Now,
		onInvites: opts.OnInvitesChanged,
		cfg:       DefaultConfig(),
		rooms:     make(map[string]*room),
		byCode:    make(map[string]*room),
		bySession: make(map[string]*room),
		stop:      make(chan struct{}),
	}
	if m.now == nil {
		m.now = time.Now
	}
	if m.access == nil {
		m.access = func(context.Context, store.User, string) (ItemInfo, error) { return ItemInfo{}, nil }
	}
	interval := opts.TickInterval
	if interval == 0 {
		interval = 250 * time.Millisecond
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if interval > 0 {
		go m.loop(ctx, interval)
	} else if ctx.Done() != nil {
		go func() {
			select {
			case <-ctx.Done():
				m.Close()
			case <-m.stop:
			}
		}()
	}
	return m
}

func (m *Manager) loop(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			m.Close()
			return
		case <-m.stop:
			return
		case <-t.C:
			m.Tick()
		}
	}
}

// Close ends every room and stops the background loop.
func (m *Manager) Close() {
	m.stopOnce.Do(func() { close(m.stop) })
	m.mu.Lock()
	defer m.mu.Unlock()
	m.closed = true
	for _, r := range m.rooms {
		m.endRoomLocked(r)
	}
}

// Config returns the current settings.
func (m *Manager) Config() WatchTogetherConfig {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.cfg
}

// SetConfig applies new settings. Disabling ends every room.
func (m *Manager) SetConfig(cfg WatchTogetherConfig) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cfg = cfg
	if !cfg.Enabled {
		for _, r := range m.rooms {
			m.endRoomLocked(r)
		}
	}
	return nil
}

// Create opens a room with p as host and returns its snapshot and p's member ID. A session can
// be in one room at a time, so p leaves any room it was in.
func (m *Manager) Create(ctx context.Context, p Participant, opts CreateOptions) (RoomState, string, error) {
	if strings.TrimSpace(opts.ItemID) == "" || opts.StartPositionMS < 0 {
		return RoomState{}, "", ErrInvalid
	}
	controlMode := opts.ControlMode
	if controlMode == "" {
		controlMode = ControlEveryone
	}
	if controlMode != ControlEveryone && controlMode != ControlHost {
		return RoomState{}, "", ErrInvalid
	}
	if !m.Config().Enabled {
		return RoomState{}, "", ErrDisabled
	}
	info, err := m.access(ctx, p.User, opts.ItemID)
	if err != nil {
		return RoomState{}, "", ErrItemUnavailable
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || !m.cfg.Enabled {
		return RoomState{}, "", ErrDisabled
	}
	if prev := m.bySession[p.SessionID]; prev != nil {
		m.removeMemberLocked(prev, m.memberBySessionLocked(prev, p.SessionID), CloseLeft)
	}
	if len(m.rooms) >= maxRooms {
		return RoomState{}, "", ErrTooManyRooms
	}
	now := m.now()
	r := &room{
		id:          randomID(),
		code:        m.newCodeLocked(),
		createdAt:   now,
		seq:         1,
		itemID:      opts.ItemID,
		durationMS:  info.DurationMS,
		state:       StateLobby,
		positionMS:  clampPosition(opts.StartPositionMS, info.DurationMS),
		anchor:      now,
		controlMode: controlMode,
		waitForAll:  opts.WaitForAll == nil || *opts.WaitForAll,
		members:     make(map[string]*member),
		subs:        make(map[*Subscription]struct{}),
		invites:     make(map[string]*invite),
	}
	// Every room opens in the lobby, paused at the start position, until everyone votes to
	// start or the host starts it.
	mb := newMember(p, now)
	r.members[mb.id] = mb
	r.hostID = mb.id
	m.rooms[r.id] = r
	m.byCode[r.code] = r
	m.bySession[p.SessionID] = r
	return m.snapshotLocked(r, now), mb.id, nil
}

// Join adds p to the room with the given code. Rejoining a room returns the existing membership.
func (m *Manager) Join(ctx context.Context, p Participant, code string) (RoomState, string, error) {
	code = NormalizeCode(code)
	if len(code) != codeLength {
		return RoomState{}, "", ErrNotFound
	}
	return m.join(ctx, p, func() *room { return m.byCode[code] }, false)
}

// join adds p to the room find returns (called with m.mu held). viaInvite requires a pending
// invite for p's user and lets them into a locked room.
func (m *Manager) join(ctx context.Context, p Participant, find func() *room, viaInvite bool) (RoomState, string, error) {
	for attempt := 0; attempt < 3; attempt++ {
		m.mu.Lock()
		if m.closed || !m.cfg.Enabled {
			m.mu.Unlock()
			return RoomState{}, "", ErrDisabled
		}
		r := find()
		if r == nil {
			m.mu.Unlock()
			return RoomState{}, "", ErrNotFound
		}
		if mb := m.memberBySessionLocked(r, p.SessionID); mb != nil {
			snap := m.snapshotLocked(r, m.now())
			m.mu.Unlock()
			return snap, mb.id, nil
		}
		if err := m.canEnterLocked(r, p, viaInvite); err != nil {
			m.mu.Unlock()
			return RoomState{}, "", err
		}
		itemID := r.itemID
		m.mu.Unlock()

		if _, err := m.access(ctx, p.User, itemID); err != nil {
			return RoomState{}, "", ErrItemUnavailable
		}

		m.mu.Lock()
		if find() != r || r.itemID != itemID {
			// The room ended or switched items while we checked access; try again.
			m.mu.Unlock()
			continue
		}
		if err := m.canEnterLocked(r, p, viaInvite); err != nil {
			m.mu.Unlock()
			return RoomState{}, "", err
		}
		if prev := m.bySession[p.SessionID]; prev != nil && prev != r {
			m.removeMemberLocked(prev, m.memberBySessionLocked(prev, p.SessionID), CloseLeft)
		}
		now := m.now()
		mb := newMember(p, now)
		r.members[mb.id] = mb
		m.bySession[p.SessionID] = r
		if r.invites[p.User.ID] != nil {
			delete(r.invites, p.User.ID)
			m.notifyInvitesLocked([]string{p.User.ID})
		}
		m.publishLocked(r, now)
		snap := m.snapshotLocked(r, now)
		m.mu.Unlock()
		return snap, mb.id, nil
	}
	return RoomState{}, "", ErrConflict
}

func (m *Manager) canEnterLocked(r *room, p Participant, viaInvite bool) error {
	if viaInvite {
		if r.invites[p.User.ID] == nil {
			return ErrNotFound
		}
	} else if r.locked {
		return ErrRoomLocked
	}
	if len(r.members) >= m.cfg.MaxParticipants {
		return ErrRoomFull
	}
	return nil
}

// Get returns the room snapshot for a member.
func (m *Manager) Get(sessionID, roomID string) (RoomState, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return RoomState{}, "", err
	}
	return m.snapshotLocked(r, m.now()), mb.id, nil
}

// Current returns the room the session is in, if any.
func (m *Manager) Current(sessionID string) (RoomState, string, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.bySession[sessionID]
	if r == nil {
		return RoomState{}, "", false
	}
	mb := m.memberBySessionLocked(r, sessionID)
	if mb == nil {
		return RoomState{}, "", false
	}
	return m.snapshotLocked(r, m.now()), mb.id, true
}

// Leave removes the session's membership.
func (m *Manager) Leave(sessionID, roomID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return err
	}
	m.removeMemberLocked(r, mb, CloseLeft)
	return nil
}

// RemoveMember lets the host remove another member.
func (m *Manager) RemoveMember(sessionID, roomID, memberID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return err
	}
	if mb.id == memberID {
		m.removeMemberLocked(r, mb, CloseLeft)
		return nil
	}
	if r.hostID != mb.id {
		return ErrNotPermitted
	}
	target := r.members[memberID]
	if target == nil {
		return ErrNotFound
	}
	m.removeMemberLocked(r, target, CloseRemoved)
	return nil
}

// UpdateSettings changes host-only options.
func (m *Manager) UpdateSettings(sessionID, roomID string, s Settings) (RoomState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return RoomState{}, err
	}
	if r.hostID != mb.id {
		return RoomState{}, ErrNotPermitted
	}
	if s.ControlMode != nil {
		if *s.ControlMode != ControlEveryone && *s.ControlMode != ControlHost {
			return RoomState{}, ErrInvalid
		}
		r.controlMode = *s.ControlMode
	}
	if s.WaitForAll != nil {
		r.waitForAll = *s.WaitForAll
	}
	if s.Locked != nil {
		r.locked = *s.Locked
	}
	now := m.now()
	m.evaluateLocked(r, now)
	m.publishLocked(r, now)
	return m.snapshotLocked(r, now), nil
}

// Control applies a play/pause/seek/set_item command.
func (m *Manager) Control(ctx context.Context, sessionID, roomID string, c Control) (RoomState, error) {
	switch c.Action {
	case ActionReady, ActionUnready, ActionStart:
		return m.lobbyControl(sessionID, roomID, c.Action)
	case ActionPlay:
	case ActionPause:
		if c.PositionMS != nil && *c.PositionMS < 0 {
			return RoomState{}, ErrInvalid
		}
	case ActionSeek:
		if c.PositionMS == nil || *c.PositionMS < 0 {
			return RoomState{}, ErrInvalid
		}
	case ActionSetItem:
		if strings.TrimSpace(c.ItemID) == "" || (c.PositionMS != nil && *c.PositionMS < 0) {
			return RoomState{}, ErrInvalid
		}
		return m.setItem(ctx, sessionID, roomID, c)
	default:
		return RoomState{}, ErrInvalid
	}

	if c.Action == ActionPlay || c.Action == ActionPause {
		// In the lobby, play/pause (a remote's play button, the space bar) are start votes,
		// which every member may cast whatever the control mode.
		vote := ActionReady
		if c.Action == ActionPause {
			vote = ActionUnready
		}
		if snap, ok, err := m.voteIfLobby(sessionID, roomID, vote); ok || err != nil {
			return snap, err
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.authorizeControlLocked(sessionID, roomID, c.BaseSeq)
	if err != nil {
		return RoomState{}, err
	}
	now := m.now()
	switch c.Action {
	case ActionPlay:
		if r.state != StatePaused {
			return m.snapshotLocked(r, now), nil
		}
		r.anchor = now
		if r.waitForAll && !m.allReadyLocked(r, now) {
			r.state = StateWaiting
			r.waitingSince = now
		} else {
			lead := leadPlay
			if !r.waitForAll {
				lead = leadNoWait
			}
			r.state = StatePlaying
			r.anchor = now.Add(lead)
		}
	case ActionPause:
		if r.state == StatePaused {
			return m.snapshotLocked(r, now), nil
		}
		r.freeze(now)
		// Freeze on the frame the pauser is looking at, so they don't jump when the pause lands;
		// a report far from the shared timeline (a stale or lagging client) is ignored.
		if c.PositionMS != nil && absDuration(*c.PositionMS-r.positionMS) <= pauseSnapMS {
			r.positionMS = clampPosition(*c.PositionMS, r.durationMS)
		}
		r.state = StatePaused
	case ActionSeek:
		r.epoch++
		r.positionMS = clampPosition(*c.PositionMS, r.durationMS)
		r.anchor = now
		for _, other := range r.members {
			other.excused = false
		}
		if r.state != StatePaused && r.state != StateLobby {
			m.startOrWaitLocked(r, now)
		}
	}
	r.seq++
	r.lastAction = &RoomAction{Kind: c.Action, MemberID: mb.id, DisplayName: mb.p.User.DisplayName, PositionMS: r.positionMS, At: now}
	m.publishLocked(r, now)
	return m.snapshotLocked(r, now), nil
}

func (m *Manager) setItem(ctx context.Context, sessionID, roomID string, c Control) (RoomState, error) {
	m.mu.Lock()
	r, mb, err := m.authorizeControlLocked(sessionID, roomID, 0)
	if err != nil {
		m.mu.Unlock()
		return RoomState{}, err
	}
	if r.itemID == c.ItemID {
		// Several clients reach the end of an episode together and all ask for the next one.
		snap := m.snapshotLocked(r, m.now())
		m.mu.Unlock()
		return snap, nil
	}
	if c.BaseSeq != 0 && c.BaseSeq != r.seq {
		m.mu.Unlock()
		return RoomState{}, ErrConflict
	}
	actor := mb.p.User
	others := make(map[string]store.User, len(r.members))
	for id, other := range r.members {
		if id != mb.id {
			others[id] = other.p.User
		}
	}
	m.mu.Unlock()

	info, err := m.access(ctx, actor, c.ItemID)
	if err != nil {
		return RoomState{}, ErrItemUnavailable
	}
	canWatch := make(map[string]bool, len(others)+1)
	canWatch[mb.id] = true
	for id, u := range others {
		_, aerr := m.access(ctx, u, c.ItemID)
		canWatch[id] = aerr == nil
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if m.rooms[roomID] != r || r.members[mb.id] != mb {
		return RoomState{}, ErrNotFound
	}
	if r.itemID == c.ItemID {
		return m.snapshotLocked(r, m.now()), nil
	}
	now := m.now()
	r.itemID = c.ItemID
	r.durationMS = info.DurationMS
	r.epoch++
	r.seq++
	r.positionMS = 0
	if c.PositionMS != nil {
		r.positionMS = clampPosition(*c.PositionMS, r.durationMS)
	}
	r.anchor = now
	for id, other := range r.members {
		// Members who joined while access was being checked weren't checked; deny until the
		// next item change. Negotiating playback re-checks access anyway.
		other.canWatch = canWatch[id]
		other.excused = false
		other.failed = false
		other.status = StatusLoading
		other.statusSince = now
	}
	if r.state != StateLobby {
		m.startOrWaitLocked(r, now)
	}
	r.lastAction = &RoomAction{Kind: ActionSetItem, MemberID: mb.id, DisplayName: mb.p.User.DisplayName, PositionMS: r.positionMS, At: now}
	m.publishLocked(r, now)
	return m.snapshotLocked(r, now), nil
}

// Heartbeat records a member's status and position.
func (m *Manager) Heartbeat(sessionID, roomID string, hb Heartbeat) (HeartbeatAck, error) {
	switch hb.Status {
	case StatusLoading, StatusReady, StatusBuffering:
	default:
		return HeartbeatAck{}, ErrInvalid
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return HeartbeatAck{}, err
	}
	now := m.now()
	changed := mb.awayShown
	mb.awayShown = false
	mb.lastSeen = now
	if hb.PositionMS >= 0 {
		mb.positionMS = hb.PositionMS
	}
	if mb.failed != hb.PlaybackFailed {
		mb.failed = hb.PlaybackFailed
		changed = true
		// Trying again must not stop a film the others are watching: they catch up when ready.
		if !mb.failed && r.state == StatePlaying {
			mb.excused = true
		}
	}
	if mb.status != hb.Status || mb.epoch != hb.Epoch {
		wasReady := r.ready(mb)
		changed = changed || mb.status != hb.Status
		mb.status = hb.Status
		mb.epoch = hb.Epoch
		mb.statusSince = now
		if r.ready(mb) {
			mb.excused = false
		}
		changed = changed || wasReady != r.ready(mb)
	}
	if m.evaluateLocked(r, now) || changed {
		m.publishLocked(r, now)
	}
	return HeartbeatAck{ServerTimeMS: now.UnixMilli(), Seq: r.seq, Epoch: r.epoch}, nil
}

// Subscribe opens an update stream for a member. The first update is the current snapshot.
func (m *Manager) Subscribe(sessionID, roomID string) (*Subscription, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return nil, err
	}
	if mb.conns >= maxSubsPerMember {
		// Evict an existing stream for this session (e.g. from a reloaded tab whose old
		// connection hasn't noticed it's gone).
		for s := range r.subs {
			if s.sessionID == sessionID {
				delete(r.subs, s)
				mb.conns--
				s.closeLocked(CloseReplaced)
				break
			}
		}
	}
	sub := &Subscription{
		m:         m,
		roomID:    roomID,
		sessionID: sessionID,
		ch:        make(chan RoomState, 1),
		done:      make(chan struct{}),
	}
	r.subs[sub] = struct{}{}
	mb.conns++
	sub.push(m.snapshotLocked(r, m.now()))
	return sub, nil
}

// List returns rooms hosted within p's household that p isn't in and may watch.
func (m *Manager) List(ctx context.Context, p Participant) []RoomSummary {
	m.mu.Lock()
	var cands []RoomSummary
	for _, r := range m.rooms {
		if r.locked || len(r.members) >= m.cfg.MaxParticipants || m.memberBySessionLocked(r, p.SessionID) != nil {
			continue
		}
		host := r.members[r.hostID]
		if host == nil || host.p.HouseholdID != p.HouseholdID {
			continue
		}
		cands = append(cands, RoomSummary{
			ID:              r.id,
			Code:            r.code,
			ItemID:          r.itemID,
			State:           r.state,
			HostDisplayName: host.p.User.DisplayName,
			MemberCount:     len(r.members),
		})
	}
	m.mu.Unlock()

	out := make([]RoomSummary, 0, len(cands))
	for _, c := range cands {
		if _, err := m.access(ctx, p.User, c.ItemID); err == nil {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// AdminList returns every room.
func (m *Manager) AdminList() []RoomState {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	out := make([]RoomState, 0, len(m.rooms))
	for _, r := range m.rooms {
		out = append(out, m.snapshotLocked(r, now))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out
}

// End closes a room (admin).
func (m *Manager) End(roomID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[roomID]
	if r == nil {
		return ErrNotFound
	}
	m.endRoomLocked(r)
	return nil
}

// Tick runs timeouts and state transitions for every room.
func (m *Manager) Tick() {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.now()
	for _, r := range m.rooms {
		for _, mb := range r.members {
			if mb.conns == 0 && now.Sub(mb.lastSeen) > removeAfter {
				// Publishes to the remaining members, or ends the room if it was the last one.
				m.removeMemberLocked(r, mb, CloseRemoved)
			}
		}
		if m.rooms[r.id] == nil {
			continue
		}
		changed := m.expireInvitesLocked(r, now)
		for _, mb := range r.members {
			if !mb.awayShown && now.Sub(mb.lastSeen) > awayAfter {
				mb.awayShown = true
				changed = true
			}
		}
		if m.evaluateLocked(r, now) {
			changed = true
		}
		if changed {
			m.publishLocked(r, now)
		}
	}
}

// --- internals (all *Locked methods require m.mu) ---

func newMember(p Participant, now time.Time) *member {
	return &member{
		id:          randomID(),
		p:           p,
		joinedAt:    now,
		lastSeen:    now,
		status:      StatusLoading,
		statusSince: now,
		canWatch:    true,
	}
}

func (m *Manager) roomMemberLocked(sessionID, roomID string) (*room, *member, error) {
	r := m.rooms[roomID]
	if r == nil {
		return nil, nil, ErrNotFound
	}
	mb := m.memberBySessionLocked(r, sessionID)
	if mb == nil {
		return nil, nil, ErrNotMember
	}
	return r, mb, nil
}

func (m *Manager) memberBySessionLocked(r *room, sessionID string) *member {
	for _, mb := range r.members {
		if mb.p.SessionID == sessionID {
			return mb
		}
	}
	return nil
}

func (m *Manager) authorizeControlLocked(sessionID, roomID string, baseSeq uint64) (*room, *member, error) {
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return nil, nil, err
	}
	if r.controlMode == ControlHost && r.hostID != mb.id {
		return nil, nil, ErrNotPermitted
	}
	if baseSeq != 0 && baseSeq != r.seq {
		return nil, nil, ErrConflict
	}
	mb.lastSeen = m.now()
	return r, mb, nil
}

func (m *Manager) removeMemberLocked(r *room, mb *member, reason string) {
	if mb == nil {
		return
	}
	delete(r.members, mb.id)
	if m.bySession[mb.p.SessionID] == r {
		delete(m.bySession, mb.p.SessionID)
	}
	for s := range r.subs {
		if s.sessionID == mb.p.SessionID {
			delete(r.subs, s)
			s.closeLocked(reason)
		}
	}
	if len(r.members) == 0 {
		m.endRoomLocked(r)
		return
	}
	now := m.now()
	if r.hostID == mb.id {
		var next *member
		for _, other := range r.members {
			if next == nil || other.joinedAt.Before(next.joinedAt) {
				next = other
			}
		}
		r.hostID = next.id
	}
	m.evaluateLocked(r, now)
	m.publishLocked(r, now)
}

func (m *Manager) endRoomLocked(r *room) {
	if len(r.invites) > 0 {
		ids := make([]string, 0, len(r.invites))
		for id := range r.invites {
			ids = append(ids, id)
		}
		r.invites = map[string]*invite{}
		m.notifyInvitesLocked(ids)
	}
	for s := range r.subs {
		s.closeLocked(CloseRoomEnded)
	}
	r.subs = map[*Subscription]struct{}{}
	for _, mb := range r.members {
		if m.bySession[mb.p.SessionID] == r {
			delete(m.bySession, mb.p.SessionID)
		}
	}
	delete(m.rooms, r.id)
	if m.byCode[r.code] == r {
		delete(m.byCode, r.code)
	}
}

func (m *Manager) newCodeLocked() string {
	for {
		c := randomCode()
		if m.byCode[c] == nil {
			return c
		}
	}
}

// blocking reports whether the room should wait for mb.
func (r *room) blocking(mb *member, now time.Time) bool {
	return mb.canWatch && !mb.excused && !mb.failed && now.Sub(mb.lastSeen) <= awayAfter
}

func (r *room) ready(mb *member) bool {
	return mb.status == StatusReady && mb.epoch == r.epoch
}

func (m *Manager) allReadyLocked(r *room, now time.Time) bool {
	for _, mb := range r.members {
		if r.blocking(mb, now) && !r.ready(mb) {
			return false
		}
	}
	return true
}

// lobbyControl applies a lobby vote, or the host's start.
func (m *Manager) lobbyControl(sessionID, roomID, action string) (RoomState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return RoomState{}, err
	}
	now := m.now()
	mb.lastSeen = now
	if r.state != StateLobby {
		// Late votes after the room started are harmless no-ops.
		return m.snapshotLocked(r, now), nil
	}
	if action == ActionStart {
		if r.hostID != mb.id {
			return RoomState{}, ErrNotPermitted
		}
		m.beginLocked(r, mb, now)
		m.publishLocked(r, now)
		return m.snapshotLocked(r, now), nil
	}
	return m.voteLocked(r, mb, action, now), nil
}

// voteIfLobby casts a start vote when the room is in the lobby; ok is false otherwise.
func (m *Manager) voteIfLobby(sessionID, roomID, action string) (RoomState, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return RoomState{}, false, err
	}
	if r.state != StateLobby {
		return RoomState{}, false, nil
	}
	now := m.now()
	mb.lastSeen = now
	return m.voteLocked(r, mb, action, now), true, nil
}

// voteLocked records a member's start vote and starts the room when it was the last one.
func (m *Manager) voteLocked(r *room, mb *member, action string, now time.Time) RoomState {
	want := action == ActionReady
	if mb.startReady != want {
		mb.startReady = want
		r.lastAction = &RoomAction{Kind: action, MemberID: mb.id, DisplayName: mb.p.User.DisplayName, PositionMS: r.positionMS, At: now}
		m.evaluateLocked(r, now)
		m.publishLocked(r, now)
	}
	return m.snapshotLocked(r, now)
}

// allVotedLocked reports whether every member the lobby waits for has voted to start. Away
// members and members who can't watch the item don't hold it up. Someone whose player failed does,
// because the others may want to wait while they try again and the host can start without them;
// a host whose player failed doesn't, because nobody else could start the room.
func (m *Manager) allVotedLocked(r *room, now time.Time) bool {
	voters := 0
	for _, mb := range r.members {
		if !mb.canWatch || now.Sub(mb.lastSeen) > awayAfter || (mb.failed && mb.id == r.hostID) {
			continue
		}
		if !mb.startReady {
			return false
		}
		voters++
	}
	return voters > 0
}

// beginLocked leaves the lobby: a synchronized start, through the readiness barrier when the
// room waits for everyone's media.
func (m *Manager) beginLocked(r *room, by *member, now time.Time) {
	for _, mb := range r.members {
		mb.startReady = false
	}
	r.anchor = now
	if r.waitForAll && !m.allReadyLocked(r, now) {
		r.state = StateWaiting
		r.waitingSince = now
	} else {
		r.state = StatePlaying
		r.anchor = now.Add(leadResume)
	}
	r.seq++
	action := &RoomAction{Kind: ActionStart, PositionMS: r.positionMS, At: now}
	if by != nil {
		action.MemberID = by.id
		action.DisplayName = by.p.User.DisplayName
	}
	r.lastAction = action
}

// startOrWaitLocked moves a room that wants to play into waiting or a synchronized start.
func (m *Manager) startOrWaitLocked(r *room, now time.Time) {
	if r.waitForAll {
		r.state = StateWaiting
		r.waitingSince = now
		return
	}
	r.state = StatePlaying
	r.anchor = now.Add(leadNoWait)
}

// evaluateLocked applies automatic transitions. It reports whether the room changed.
func (m *Manager) evaluateLocked(r *room, now time.Time) bool {
	switch r.state {
	case StateLobby:
		if !m.allVotedLocked(r, now) {
			return false
		}
		m.beginLocked(r, nil, now)
		return true
	case StateWaiting:
		ready := !r.waitForAll || m.allReadyLocked(r, now)
		if !ready && now.Sub(r.waitingSince) >= maxWait {
			for _, mb := range r.members {
				if r.blocking(mb, now) && !r.ready(mb) {
					mb.excused = true
				}
			}
			ready = true
		}
		if !ready {
			return false
		}
		lead := leadResume
		if !r.waitForAll {
			lead = leadNoWait
		}
		r.state = StatePlaying
		r.anchor = now.Add(lead)
		r.seq++
		r.lastAction = &RoomAction{Kind: ActionResume, PositionMS: r.positionMS, At: now}
		return true
	case StatePlaying:
		if !r.waitForAll || now.Before(r.anchor.Add(stallGrace)) {
			return false
		}
		for _, mb := range r.members {
			if !r.blocking(mb, now) || r.ready(mb) {
				continue
			}
			if now.Sub(mb.statusSince) < stallGrace {
				continue
			}
			r.freeze(now)
			r.state = StateWaiting
			r.waitingSince = now
			r.seq++
			r.lastAction = &RoomAction{Kind: ActionStall, MemberID: mb.id, DisplayName: mb.p.User.DisplayName, PositionMS: r.positionMS, At: now}
			return true
		}
	}
	return false
}

// freeze pins the current playback position as the anchor.
func (r *room) freeze(now time.Time) {
	r.positionMS = r.positionAt(now)
	r.anchor = now
}

func (r *room) positionAt(now time.Time) int64 {
	if r.state != StatePlaying || !now.After(r.anchor) {
		return r.positionMS
	}
	return clampPosition(r.positionMS+now.Sub(r.anchor).Milliseconds(), r.durationMS)
}

func (m *Manager) publishLocked(r *room, now time.Time) {
	if len(r.subs) == 0 {
		return
	}
	snap := m.snapshotLocked(r, now)
	for s := range r.subs {
		s.push(snap)
	}
}

func (m *Manager) snapshotLocked(r *room, now time.Time) RoomState {
	members := make([]RoomMember, 0, len(r.members))
	for _, mb := range r.members {
		status := mb.status
		switch {
		case now.Sub(mb.lastSeen) > awayAfter:
			status = StatusAway
		case status == StatusReady && mb.epoch != r.epoch:
			// Ready on an old timeline (before a seek or item change) isn't ready for this one;
			// report it the way the barrier sees it so clients can say who they're waiting for.
			status = StatusLoading
		}
		members = append(members, RoomMember{
			ID:             mb.id,
			UserID:         mb.p.User.ID,
			DisplayName:    mb.p.User.DisplayName,
			AvatarURL:      mb.p.AvatarURL,
			AvatarIcon:     mb.p.User.AvatarIcon,
			IsHost:         mb.id == r.hostID,
			Status:         status,
			CanWatch:       mb.canWatch,
			StartReady:     mb.startReady,
			PlaybackFailed: mb.failed,
			PositionMS:     mb.positionMS,
			JoinedAt:       mb.joinedAt,
		})
	}
	sort.Slice(members, func(i, j int) bool {
		if !members[i].JoinedAt.Equal(members[j].JoinedAt) {
			return members[i].JoinedAt.Before(members[j].JoinedAt)
		}
		return members[i].ID < members[j].ID
	})
	var last *RoomAction
	if r.lastAction != nil {
		a := *r.lastAction
		last = &a
	}
	return RoomState{
		ID:                 r.id,
		Code:               r.code,
		Seq:                r.seq,
		Epoch:              r.epoch,
		ItemID:             r.itemID,
		State:              r.state,
		PositionMS:         r.positionMS,
		AnchorServerTimeMS: r.anchor.UnixMilli(),
		ServerTimeMS:       now.UnixMilli(),
		DurationMS:         r.durationMS,
		ControlMode:        r.controlMode,
		WaitForAll:         r.waitForAll,
		Locked:             r.locked,
		HostMemberID:       r.hostID,
		MaxParticipants:    m.cfg.MaxParticipants,
		Members:            members,
		Invited:            r.inviteesSnapshot(),
		LastAction:         last,
		CreatedAt:          r.createdAt,
	}
}

func absDuration(ms int64) int64 {
	if ms < 0 {
		return -ms
	}
	return ms
}

func clampPosition(pos, duration int64) int64 {
	if pos < 0 {
		return 0
	}
	if duration > 0 && pos > duration {
		return duration
	}
	return pos
}

// NormalizeCode uppercases a join code and strips separators.
func NormalizeCode(code string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(code) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}

func randomCode() string {
	var b [codeLength]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	out := make([]byte, codeLength)
	// 256 % 31 leaves a slight bias toward the first few characters; irrelevant for a
	// short-lived, rate-limited join code.
	for i, v := range b {
		out[i] = codeAlphabet[int(v)%len(codeAlphabet)]
	}
	return string(out)
}
