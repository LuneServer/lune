package together

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

const (
	movieID      = "movie-1"
	nextID       = "episode-2"
	restrictedID = "restricted"
)

func newTestManager(t *testing.T) (*Manager, *fakeClock) {
	t.Helper()
	clock := &fakeClock{now: time.Date(2026, 12, 9, 20, 0, 0, 0, time.UTC)}
	m := NewManager(context.Background(), Options{
		Now:          clock.Now,
		TickInterval: -1,
		Access: func(_ context.Context, u store.User, itemID string) (ItemInfo, error) {
			if itemID == restrictedID && u.IsKids {
				return ItemInfo{}, ErrItemUnavailable
			}
			if itemID == "missing" {
				return ItemInfo{}, ErrItemUnavailable
			}
			return ItemInfo{DurationMS: 2 * 60 * 60 * 1000}, nil
		},
	})
	t.Cleanup(m.Close)
	return m, clock
}

func participant(id string) Participant {
	return Participant{
		SessionID:   "sess-" + id,
		User:        store.User{ID: "user-" + id, DisplayName: id},
		HouseholdID: "user-" + id,
	}
}

func memberStatus(s RoomState, name string) string {
	for _, mb := range s.Members {
		if mb.DisplayName == name {
			return mb.Status
		}
	}
	return ""
}

func ptr[T any](v T) *T { return &v }

func ready(t *testing.T, m *Manager, p Participant, roomID string, epoch uint64) {
	t.Helper()
	if _, err := m.Heartbeat(p.SessionID, roomID, Heartbeat{Status: StatusReady, Epoch: epoch}); err != nil {
		t.Fatalf("heartbeat(%s): %v", p.User.DisplayName, err)
	}
}

// startRoom has the host start the lobby straight away.
func startRoom(t *testing.T, m *Manager, host Participant, roomID string) RoomState {
	t.Helper()
	s, err := m.Control(context.Background(), host.SessionID, roomID, Control{Action: ActionStart})
	if err != nil {
		t.Fatalf("start: %v", err)
	}
	return s
}

func startReady(s RoomState, name string) bool {
	for _, mb := range s.Members {
		if mb.DisplayName == name {
			return mb.StartReady
		}
	}
	return false
}

func mustGet(t *testing.T, m *Manager, p Participant, roomID string) RoomState {
	t.Helper()
	snap, _, err := m.Get(p.SessionID, roomID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	return snap
}

func TestCreateJoinAndSynchronizedStart(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")

	snap, hostMember, err := m.Create(context.Background(), host, CreateOptions{ItemID: movieID, StartPositionMS: 60_000})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if snap.State != StateLobby || snap.HostMemberID != hostMember || len(snap.Code) != codeLength {
		t.Fatalf("unexpected new room: %+v", snap)
	}

	joined, guestMember, err := m.Join(context.Background(), guest, snap.Code[:3]+"-"+snap.Code[3:])
	if err != nil {
		t.Fatalf("join with formatted code: %v", err)
	}
	if guestMember == hostMember || len(joined.Members) != 2 {
		t.Fatalf("unexpected membership: %+v", joined)
	}

	// Changing your mind un-votes.
	if s, _ := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionReady}); !startReady(s, "sam") || s.State != StateLobby {
		t.Fatal("sam's vote wasn't recorded")
	}
	if s, _ := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionUnready}); startReady(s, "sam") || s.State != StateLobby {
		t.Fatalf("unready: state=%s sam=%v", s.State, startReady(s, "sam"))
	}
	// The lobby waits for every Start vote; play counts as one.
	ready(t, m, host, snap.ID, 0)
	if s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPlay}); err != nil || s.State != StateLobby || !startReady(s, "alex") || startReady(s, "sam") {
		t.Fatalf("host vote: state=%s err=%v, want lobby with only alex ready", s.State, err)
	}
	// The last vote starts the room, through the media barrier while sam is still loading.
	s, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionReady})
	if err != nil || s.State != StateWaiting || s.LastAction == nil || s.LastAction.Kind != ActionStart {
		t.Fatalf("last vote: state=%s last=%+v err=%v, want waiting after start", s.State, s.LastAction, err)
	}
	if startReady(s, "alex") || startReady(s, "sam") {
		t.Fatal("votes should clear once the room starts")
	}

	ready(t, m, guest, snap.ID, 0)
	s = mustGet(t, m, host, snap.ID)
	if s.State != StatePlaying {
		t.Fatalf("state = %s, want playing once everyone is ready", s.State)
	}
	if got := s.AnchorServerTimeMS - clock.Now().UnixMilli(); got != leadResume.Milliseconds() {
		t.Fatalf("start lead = %dms, want %dms", got, leadResume.Milliseconds())
	}
	if s.LastAction == nil || s.LastAction.Kind != ActionResume {
		t.Fatalf("last action = %+v, want resume", s.LastAction)
	}

	// Pausing 10s after the synchronized start freezes the expected position.
	clock.Advance(leadResume + 10*time.Second)
	ready(t, m, host, snap.ID, 0)
	ready(t, m, guest, snap.ID, 0)
	s, err = m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionPause})
	if err != nil {
		t.Fatalf("pause: %v", err)
	}
	if s.State != StatePaused || s.PositionMS != 70_000 {
		t.Fatalf("after pause: state=%s position=%d, want paused at 70000", s.State, s.PositionMS)
	}
	if s.LastAction == nil || s.LastAction.Kind != ActionPause || s.LastAction.DisplayName != "sam" {
		t.Fatalf("last action = %+v, want sam paused", s.LastAction)
	}

	// Play from paused with everyone ready starts after the short lead.
	s, err = m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPlay})
	if err != nil {
		t.Fatalf("play: %v", err)
	}
	if s.State != StatePlaying || s.AnchorServerTimeMS-clock.Now().UnixMilli() != leadPlay.Milliseconds() {
		t.Fatalf("after play: %+v", s)
	}
}

func TestLobbyHostStartAndVotesInHostOnlyRooms(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest, kim := participant("alex"), participant("sam"), participant("kim")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID, StartPositionMS: 90_000, ControlMode: ControlHost})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	_, _, _ = m.Join(context.Background(), kim, snap.Code)

	// Voting isn't control: a guest's play button votes even in a host-only room.
	if s, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionPlay}); err != nil || !startReady(s, "sam") {
		t.Fatalf("guest vote in host-only room: err=%v", err)
	}
	if _, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionStart}); !errors.Is(err, ErrNotPermitted) {
		t.Fatalf("guest start err = %v, want ErrNotPermitted", err)
	}
	// Members who've gone quiet don't hold the vote up.
	clock.Advance(awayAfter + time.Second)
	ready(t, m, host, snap.ID, 0)
	ready(t, m, guest, snap.ID, 0)
	if s, _ := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionReady}); s.State != StatePlaying {
		t.Fatalf("state = %s, away kim must not block the start", s.State)
	}

	// The host can start without waiting for votes; everyone's media is ready, so it counts down.
	m2, clock2 := newTestManager(t)
	snap2, _, _ := m2.Create(context.Background(), host, CreateOptions{ItemID: movieID, StartPositionMS: 90_000})
	_, _, _ = m2.Join(context.Background(), guest, snap2.Code)
	ready(t, m2, host, snap2.ID, 0)
	ready(t, m2, guest, snap2.ID, 0)
	s := startRoom(t, m2, host, snap2.ID)
	if s.State != StatePlaying || s.AnchorServerTimeMS-clock2.Now().UnixMilli() != leadResume.Milliseconds() || s.PositionMS != 90_000 {
		t.Fatalf("host start: %+v", s)
	}
	if s.LastAction == nil || s.LastAction.Kind != ActionStart || s.LastAction.DisplayName != "alex" {
		t.Fatalf("last action = %+v, want alex started", s.LastAction)
	}
	// Votes after the start are harmless.
	if s, err := m2.Control(context.Background(), guest.SessionID, snap2.ID, Control{Action: ActionReady}); err != nil || s.State != StatePlaying {
		t.Fatalf("late vote: state=%s err=%v", s.State, err)
	}
}

func TestPauseFreezesOnPausersFrame(t *testing.T) {
	m, clock := newTestManager(t)
	host := participant("alex")
	snap, _, err := m.Create(context.Background(), host, CreateOptions{ItemID: movieID, StartPositionMS: 60_000})
	if err != nil {
		t.Fatal(err)
	}
	ready(t, m, host, snap.ID, 0)
	startRoom(t, m, host, snap.ID)
	clock.Advance(leadResume + 10*time.Second) // timeline is now at 70s

	// A pauser 180ms behind the timeline freezes everyone on their frame.
	s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPause, PositionMS: ptr(int64(69_820))})
	if err != nil {
		t.Fatal(err)
	}
	if s.State != StatePaused || s.PositionMS != 69_820 {
		t.Fatalf("pause = %s @ %d, want paused @ 69820", s.State, s.PositionMS)
	}

	// A report far off the timeline is ignored in favour of the shared position.
	if _, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPlay}); err != nil {
		t.Fatal(err)
	}
	clock.Advance(leadPlay + 5*time.Second) // 69.82 + 5 = 74.82s
	s, err = m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPause, PositionMS: ptr(int64(10_000))})
	if err != nil {
		t.Fatal(err)
	}
	if s.PositionMS != 74_820 {
		t.Fatalf("position = %d, want shared 74820", s.PositionMS)
	}
	if _, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionPause, PositionMS: ptr(int64(-1))}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("negative pause position: %v, want ErrInvalid", err)
	}
}

func TestStallPausesRoomAndResumes(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	if _, _, err := m.Join(context.Background(), guest, snap.Code); err != nil {
		t.Fatal(err)
	}
	ready(t, m, host, snap.ID, 0)
	ready(t, m, guest, snap.ID, 0)
	startRoom(t, m, host, snap.ID)
	clock.Advance(leadResume + 5*time.Second)

	if _, err := m.Heartbeat(guest.SessionID, snap.ID, Heartbeat{Status: StatusBuffering}); err != nil {
		t.Fatal(err)
	}
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, a brief stall within grace should not pause the room", s.State)
	}

	clock.Advance(stallGrace)
	ready(t, m, host, snap.ID, 0)
	m.Tick()
	s := mustGet(t, m, host, snap.ID)
	if s.State != StateWaiting || s.LastAction == nil || s.LastAction.Kind != ActionStall || s.LastAction.DisplayName != "sam" {
		t.Fatalf("after stall: state=%s last=%+v, want waiting for sam", s.State, s.LastAction)
	}
	wantPos := (5*time.Second + stallGrace).Milliseconds()
	if s.PositionMS != wantPos {
		t.Fatalf("frozen position = %d, want %d", s.PositionMS, wantPos)
	}

	ready(t, m, guest, snap.ID, 0)
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, want playing once sam recovers", s.State)
	}
}

func TestSeekRequiresEveryoneOnNewEpoch(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	ready(t, m, host, snap.ID, 0)
	ready(t, m, guest, snap.ID, 0)
	startRoom(t, m, host, snap.ID)
	clock.Advance(3 * time.Second)

	s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(600_000))})
	if err != nil {
		t.Fatalf("seek: %v", err)
	}
	if s.Epoch != 1 || s.State != StateWaiting || s.PositionMS != 600_000 {
		t.Fatalf("after seek: %+v", s)
	}
	// Stale readiness (epoch 0) doesn't count.
	ready(t, m, host, snap.ID, 0)
	ready(t, m, guest, snap.ID, 0)
	if s := mustGet(t, m, host, snap.ID); s.State != StateWaiting {
		t.Fatalf("state = %s, readiness from the old epoch must not start playback", s.State)
	} else if got := memberStatus(s, "sam"); got != StatusLoading {
		t.Fatalf("sam reported %q, want loading while ready only on the old epoch", got)
	}
	ready(t, m, host, snap.ID, 1)
	if s := mustGet(t, m, host, snap.ID); memberStatus(s, "alex") != StatusReady || memberStatus(s, "sam") != StatusLoading {
		t.Fatalf("statuses alex=%q sam=%q, want ready/loading", memberStatus(s, "alex"), memberStatus(s, "sam"))
	}
	ready(t, m, guest, snap.ID, 1)
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, want playing", s.State)
	}

	// Seeking beyond the item's end clamps to its duration.
	s, _ = m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(99 * 60 * 60 * 1000))})
	if s.PositionMS != s.DurationMS {
		t.Fatalf("position = %d, want clamp to %d", s.PositionMS, s.DurationMS)
	}
}

func TestWaitingTimesOutAndExcusesSlowMember(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	ready(t, m, host, snap.ID, 0)
	if s := startRoom(t, m, host, snap.ID); s.State != StateWaiting {
		t.Fatalf("state = %s, want waiting for the loading guest", s.State)
	}
	for elapsed := time.Duration(0); elapsed < maxWait; elapsed += 5 * time.Second {
		ready(t, m, host, snap.ID, 0)
		_, _ = m.Heartbeat(guest.SessionID, snap.ID, Heartbeat{Status: StatusLoading})
		m.Tick()
		clock.Advance(5 * time.Second)
	}
	ready(t, m, host, snap.ID, 0)
	_, _ = m.Heartbeat(guest.SessionID, snap.ID, Heartbeat{Status: StatusLoading})
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, want playing after max wait", s.State)
	}
	// The excused member doesn't immediately stall the room again.
	clock.Advance(leadResume + 3*stallGrace)
	ready(t, m, host, snap.ID, 0)
	_, _ = m.Heartbeat(guest.SessionID, snap.ID, Heartbeat{Status: StatusLoading})
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, excused member must not re-stall the room", s.State)
	}
}

func TestDontWaitForAllStartsImmediately(t *testing.T) {
	m, clock := newTestManager(t)
	host := participant("alex")
	snap, _, err := m.Create(context.Background(), host, CreateOptions{ItemID: movieID, WaitForAll: ptr(false)})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Join(context.Background(), participant("sam"), snap.Code); err != nil {
		t.Fatal(err)
	}
	// Starting doesn't wait for the loading guest.
	if s := startRoom(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, a no-wait room starts without the guest", s.State)
	}
	// Seeking doesn't wait for the loading guest either; it starts after a short lead.
	s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(10_000))})
	if err != nil {
		t.Fatal(err)
	}
	if s.State != StatePlaying || s.AnchorServerTimeMS-clock.Now().UnixMilli() != leadNoWait.Milliseconds() {
		t.Fatalf("unexpected state without waiting: %+v", s)
	}
	clock.Advance(leadNoWait + 3*stallGrace)
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, a loading guest must not stall a no-wait room", s.State)
	}
}

func TestHostOnlyControlAndSettings(t *testing.T) {
	m, _ := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID, ControlMode: ControlHost})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	startRoom(t, m, host, snap.ID)

	if _, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionPause}); !errors.Is(err, ErrNotPermitted) {
		t.Fatalf("guest pause err = %v, want ErrNotPermitted", err)
	}
	if _, err := m.UpdateSettings(guest.SessionID, snap.ID, Settings{ControlMode: ptr(ControlEveryone)}); !errors.Is(err, ErrNotPermitted) {
		t.Fatalf("guest settings err = %v, want ErrNotPermitted", err)
	}
	if _, err := m.UpdateSettings(host.SessionID, snap.ID, Settings{ControlMode: ptr(ControlEveryone), Locked: ptr(true)}); err != nil {
		t.Fatalf("host settings: %v", err)
	}
	if _, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionPause}); err != nil {
		t.Fatalf("guest pause after opening controls: %v", err)
	}
	if _, _, err := m.Join(context.Background(), participant("kim"), snap.Code); !errors.Is(err, ErrRoomLocked) {
		t.Fatalf("join locked room err = %v, want ErrRoomLocked", err)
	}
}

func TestStaleBaseSeqConflicts(t *testing.T) {
	m, _ := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)

	s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(1000)), BaseSeq: snap.Seq})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(5000)), BaseSeq: snap.Seq}); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale seek err = %v, want ErrConflict", err)
	}
	if _, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionSeek, PositionMS: ptr(int64(5000)), BaseSeq: s.Seq}); err != nil {
		t.Fatalf("fresh seek: %v", err)
	}
}

func TestSetItemChecksAccessPerMember(t *testing.T) {
	m, _ := newTestManager(t)
	host, kid := participant("alex"), participant("kid")
	kid.User.IsKids = true
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, kidMember, _ := m.Join(context.Background(), kid, snap.Code)
	startRoom(t, m, host, snap.ID)

	if _, err := m.Control(context.Background(), kid.SessionID, snap.ID, Control{Action: ActionSetItem, ItemID: restrictedID}); !errors.Is(err, ErrItemUnavailable) {
		t.Fatalf("kid set_item err = %v, want ErrItemUnavailable", err)
	}
	s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSetItem, ItemID: restrictedID})
	if err != nil {
		t.Fatalf("host set_item: %v", err)
	}
	if s.ItemID != restrictedID || s.Epoch != 1 || s.State != StateWaiting {
		t.Fatalf("after set_item: %+v", s)
	}
	for _, mb := range s.Members {
		if want := mb.ID != kidMember; mb.CanWatch != want {
			t.Fatalf("member %s can_watch = %v, want %v", mb.DisplayName, mb.CanWatch, want)
		}
	}
	// The kid can't watch, so they don't hold the room up.
	ready(t, m, host, snap.ID, 1)
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, members who can't watch must not block", s.State)
	}
	// Repeating set_item for the current item is a no-op (several clients auto-advancing).
	again, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionSetItem, ItemID: restrictedID})
	if err != nil || again.Epoch != 1 {
		t.Fatalf("repeat set_item: epoch=%d err=%v", again.Epoch, err)
	}

	// A kid can't join a room playing something above their rating.
	if _, _, err := m.Join(context.Background(), participant("kid2"), snap.Code); err != nil {
		t.Fatalf("adult join: %v", err)
	}
	kid3 := participant("kid3")
	kid3.User.IsKids = true
	if _, _, err := m.Join(context.Background(), kid3, snap.Code); !errors.Is(err, ErrItemUnavailable) {
		t.Fatalf("kid join err = %v, want ErrItemUnavailable", err)
	}
}

func TestHostTransferRoomEndAndSubscriptions(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	clock.Advance(time.Second)
	_, guestMember, _ := m.Join(context.Background(), guest, snap.Code)

	sub, err := m.Subscribe(guest.SessionID, snap.ID)
	if err != nil {
		t.Fatal(err)
	}
	first := <-sub.Updates()
	if first.ID != snap.ID {
		t.Fatalf("first update = %+v", first)
	}

	if err := m.Leave(host.SessionID, snap.ID); err != nil {
		t.Fatal(err)
	}
	update := <-sub.Updates()
	if update.HostMemberID != guestMember || len(update.Members) != 1 {
		t.Fatalf("after host left: %+v", update)
	}
	if _, err := m.Subscribe(host.SessionID, snap.ID); !errors.Is(err, ErrNotMember) {
		t.Fatalf("former host subscribe err = %v, want ErrNotMember", err)
	}

	if err := m.Leave(guest.SessionID, snap.ID); err != nil {
		t.Fatal(err)
	}
	select {
	case <-sub.Done():
	case <-time.After(time.Second):
		t.Fatal("subscription not closed when its member left")
	}
	if sub.Reason() != CloseLeft {
		t.Fatalf("close reason = %q", sub.Reason())
	}
	if _, _, err := m.Join(context.Background(), participant("kim"), snap.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("join ended room err = %v, want ErrNotFound", err)
	}
}

func TestSilentMembersGoAwayThenAreRemoved(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	ready(t, m, host, snap.ID, 0)
	startRoom(t, m, host, snap.ID)

	for elapsed := time.Duration(0); elapsed <= awayAfter; elapsed += time.Second {
		ready(t, m, host, snap.ID, 0)
		clock.Advance(time.Second)
	}
	m.Tick()
	s := mustGet(t, m, host, snap.ID)
	if st := memberStatus(s, "sam"); st != StatusAway {
		t.Fatalf("guest status = %s, want away", st)
	}
	// Away members don't block, so the host plays alone.
	ready(t, m, host, snap.ID, 0)
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state = %s, away members must not block", s.State)
	}

	for elapsed := time.Duration(0); elapsed <= removeAfter; elapsed += 5 * time.Second {
		ready(t, m, host, snap.ID, 0)
		clock.Advance(5 * time.Second)
	}
	ready(t, m, host, snap.ID, 0)
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); len(s.Members) != 1 {
		t.Fatalf("members = %d, want silent guest removed", len(s.Members))
	}
}

func TestOneRoomPerSessionAndListing(t *testing.T) {
	m, _ := newTestManager(t)
	host, sibling, stranger := participant("alex"), participant("jo"), participant("kim")
	sibling.HouseholdID = host.HouseholdID

	first, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	if got := m.List(context.Background(), sibling); len(got) != 1 || got[0].ID != first.ID || got[0].HostDisplayName != "alex" {
		t.Fatalf("household listing = %+v", got)
	}
	if got := m.List(context.Background(), stranger); len(got) != 0 {
		t.Fatalf("other households must not see the room: %+v", got)
	}

	second, _, err := m.Create(context.Background(), host, CreateOptions{ItemID: nextID})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Get(host.SessionID, first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("first room should end when its only member starts another: %v", err)
	}
	if cur, _, ok := m.Current(host.SessionID); !ok || cur.ID != second.ID {
		t.Fatalf("current room = %+v ok=%v", cur, ok)
	}
}

func TestConfigLimitsAndDisable(t *testing.T) {
	m, _ := newTestManager(t)
	if err := m.SetConfig(WatchTogetherConfig{Enabled: true, MaxParticipants: 1}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid config err = %v", err)
	}
	if err := m.SetConfig(WatchTogetherConfig{Enabled: true, MaxParticipants: 2}); err != nil {
		t.Fatal(err)
	}
	snap, _, _ := m.Create(context.Background(), participant("alex"), CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), participant("sam"), snap.Code)
	if _, _, err := m.Join(context.Background(), participant("kim"), snap.Code); !errors.Is(err, ErrRoomFull) {
		t.Fatalf("join full room err = %v", err)
	}
	if _, _, err := m.Create(context.Background(), participant("kim"), CreateOptions{ItemID: "missing"}); !errors.Is(err, ErrItemUnavailable) {
		t.Fatalf("create with inaccessible item err = %v", err)
	}

	if err := m.SetConfig(WatchTogetherConfig{Enabled: false, MaxParticipants: 8}); err != nil {
		t.Fatal(err)
	}
	if len(m.AdminList()) != 0 {
		t.Fatal("disabling must end every room")
	}
	if _, _, err := m.Create(context.Background(), participant("alex"), CreateOptions{ItemID: movieID}); !errors.Is(err, ErrDisabled) {
		t.Fatalf("create while disabled err = %v", err)
	}
}

func TestInvitesLetPeopleIntoLockedRooms(t *testing.T) {
	notified := make(chan []string, 16)
	clock := &fakeClock{now: time.Date(2026, 12, 9, 20, 0, 0, 0, time.UTC)}
	m := NewManager(context.Background(), Options{Now: clock.Now, TickInterval: -1, OnInvitesChanged: func(ids []string) { notified <- ids }})
	t.Cleanup(m.Close)
	waitNotified := func(want string) {
		t.Helper()
		select {
		case ids := <-notified:
			for _, id := range ids {
				if id == want {
					return
				}
			}
			t.Fatalf("notified %v, want %s", ids, want)
		case <-time.After(2 * time.Second):
			t.Fatalf("no invite notification for %s", want)
		}
	}

	host, guest, sam, kim := participant("alex"), participant("jo"), participant("sam"), participant("kim")
	snap, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _, _ = m.Join(context.Background(), guest, snap.Code)
	if _, err := m.UpdateSettings(host.SessionID, snap.ID, Settings{Locked: ptr(true)}); err != nil {
		t.Fatal(err)
	}

	// Only the host invites into a locked room.
	if _, err := m.Invite(guest.SessionID, snap.ID, []Invitee{{User: sam.User}}); !errors.Is(err, ErrRoomLocked) {
		t.Fatalf("guest invite into locked room err = %v, want ErrRoomLocked", err)
	}
	res, err := m.Invite(host.SessionID, snap.ID, []Invitee{{User: sam.User}, {User: guest.User}, {User: kim.User}})
	if err != nil || res[sam.User.ID] != InviteSent || res[guest.User.ID] != InviteAlready {
		t.Fatalf("invite results = %v err=%v", res, err)
	}
	waitNotified(sam.User.ID)
	if s := mustGet(t, m, host, snap.ID); len(s.Invited) != 2 {
		t.Fatalf("invited = %+v, want sam and kim pending", s.Invited)
	}
	invites := m.Invites(sam.User.ID)
	if len(invites) != 1 || invites[0].RoomID != snap.ID || invites[0].FromDisplayName != "alex" || invites[0].State != StateLobby {
		t.Fatalf("sam's invites = %+v", invites)
	}

	// The code alone doesn't get past the lock; the invite does, once.
	if _, _, err := m.Join(context.Background(), sam, snap.Code); !errors.Is(err, ErrRoomLocked) {
		t.Fatalf("code join to locked room err = %v", err)
	}
	if _, _, err := m.AcceptInvite(context.Background(), sam, snap.ID); err != nil {
		t.Fatalf("accept: %v", err)
	}
	waitNotified(sam.User.ID)
	if len(m.Invites(sam.User.ID)) != 0 {
		t.Fatal("accepted invite should be gone")
	}
	other := participant("sam2")
	other.User.ID = "user-nobody"
	if _, _, err := m.AcceptInvite(context.Background(), other, snap.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("accept without invite err = %v, want ErrNotFound", err)
	}

	// Declining drops it; ending the room clears the rest.
	if err := m.DeclineInvite(kim.User.ID, snap.ID); err != nil {
		t.Fatal(err)
	}
	waitNotified(kim.User.ID)
	_, _ = m.Invite(host.SessionID, snap.ID, []Invitee{{User: kim.User}})
	waitNotified(kim.User.ID)
	if err := m.End(snap.ID); err != nil {
		t.Fatal(err)
	}
	waitNotified(kim.User.ID)
	if len(m.Invites(kim.User.ID)) != 0 {
		t.Fatal("invites must end with the room")
	}

	// Unanswered invites expire.
	snap2, _, _ := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	_, _ = m.Invite(host.SessionID, snap2.ID, []Invitee{{User: kim.User}})
	waitNotified(kim.User.ID)
	for elapsed := time.Duration(0); elapsed <= inviteTTL; elapsed += 30 * time.Second {
		ready(t, m, host, snap2.ID, 0)
		clock.Advance(30 * time.Second)
	}
	ready(t, m, host, snap2.ID, 0)
	m.Tick()
	if len(m.Invites(kim.User.ID)) != 0 {
		t.Fatal("invite should have expired")
	}
}

func TestFailedPlayerDoesNotHoldUpAStartedRoom(t *testing.T) {
	m, clock := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, err := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Join(context.Background(), guest, snap.Code); err != nil {
		t.Fatal(err)
	}
	report := func(p Participant, hb Heartbeat) {
		t.Helper()
		if _, err := m.Heartbeat(p.SessionID, snap.ID, hb); err != nil {
			t.Fatal(err)
		}
	}
	failed := func() bool {
		for _, mb := range mustGet(t, m, host, snap.ID).Members {
			if mb.DisplayName == "sam" {
				return mb.PlaybackFailed
			}
		}
		return false
	}

	ready(t, m, host, snap.ID, 0)
	report(guest, Heartbeat{Status: StatusLoading, PlaybackFailed: true})
	if !failed() {
		t.Fatal("the others should see that sam's player failed")
	}

	// The lobby still waits for sam's vote, and the host can start without it.
	if s, err := m.Control(context.Background(), host.SessionID, snap.ID, Control{Action: ActionReady}); err != nil || s.State != StateLobby {
		t.Fatalf("state %q, err %v; want the lobby to stay open", s.State, err)
	}
	if s := startRoom(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state %q, want playing without waiting for sam", s.State)
	}
	clock.Advance(leadResume + stallGrace + time.Second)
	ready(t, m, host, snap.ID, 0)
	report(guest, Heartbeat{Status: StatusLoading, PlaybackFailed: true})
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying {
		t.Fatalf("state %q, want the room to play on", s.State)
	}

	// Sam tries again: the film doesn't stop, and once caught up sam counts again.
	report(guest, Heartbeat{Status: StatusLoading})
	clock.Advance(stallGrace + time.Second)
	ready(t, m, host, snap.ID, 0)
	report(guest, Heartbeat{Status: StatusLoading})
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StatePlaying || failed() {
		t.Fatalf("state %q failed=%v, want playing and not failed", s.State, failed())
	}
	ready(t, m, guest, snap.ID, 0)
	report(guest, Heartbeat{Status: StatusBuffering})
	clock.Advance(stallGrace + time.Second)
	ready(t, m, host, snap.ID, 0)
	m.Tick()
	if s := mustGet(t, m, host, snap.ID); s.State != StateWaiting {
		t.Fatalf("state %q, want the room to wait for sam's buffering again", s.State)
	}
}

func TestLobbyDoesNotWaitForAHostWhosePlayerFailed(t *testing.T) {
	m, _ := newTestManager(t)
	host, guest := participant("alex"), participant("sam")
	snap, _, err := m.Create(context.Background(), host, CreateOptions{ItemID: movieID})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Join(context.Background(), guest, snap.Code); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Heartbeat(host.SessionID, snap.ID, Heartbeat{Status: StatusLoading, PlaybackFailed: true}); err != nil {
		t.Fatal(err)
	}
	ready(t, m, guest, snap.ID, 0)
	s, err := m.Control(context.Background(), guest.SessionID, snap.ID, Control{Action: ActionReady})
	if err != nil || s.State != StatePlaying {
		t.Fatalf("state %q, err %v; nobody else could have started it", s.State, err)
	}
}
