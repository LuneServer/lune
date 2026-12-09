package together

import (
	"context"
	"sort"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

const (
	// inviteTTL bounds how long an unanswered invite stays pending.
	inviteTTL = 12 * time.Hour
	// maxInvitesPerRoom bounds pending invites so a room can't be used to spam a server.
	maxInvitesPerRoom = 48
)

// Invite results for each invitee.
const (
	InviteSent    = "invited"
	InviteAlready = "already_here"
)

// Invite is a pending invitation as the invitee sees it.
type Invite struct {
	RoomID          string    `json:"room_id"`
	Code            string    `json:"code"`
	ItemID          string    `json:"item_id"`
	State           string    `json:"state" enum:"lobby,playing,paused,waiting"`
	FromUserID      string    `json:"from_user_id"`
	FromDisplayName string    `json:"from_display_name"`
	FromAvatarURL   string    `json:"from_avatar_url,omitempty"`
	FromAvatarIcon  string    `json:"from_avatar_icon,omitempty"`
	MemberCount     int       `json:"member_count"`
	InvitedAt       time.Time `json:"invited_at"`
}

// RoomInvitee is a pending invitee as room members see it.
type RoomInvitee struct {
	UserID      string    `json:"user_id"`
	DisplayName string    `json:"display_name"`
	AvatarURL   string    `json:"avatar_url,omitempty"`
	AvatarIcon  string    `json:"avatar_icon,omitempty"`
	InvitedBy   string    `json:"invited_by"`
	InvitedAt   time.Time `json:"invited_at"`
}

// Invitee is someone being invited; the caller has already resolved and vetted them.
type Invitee struct {
	User      store.User
	AvatarURL string
}

type invite struct {
	user Invitee
	from Participant
	at   time.Time
}

// Invite invites users to the room the session is in. Any member may invite, except that only
// the host may invite into a locked room. It returns each user's result (InviteSent or
// InviteAlready).
func (m *Manager) Invite(sessionID, roomID string, users []Invitee) (map[string]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, mb, err := m.roomMemberLocked(sessionID, roomID)
	if err != nil {
		return nil, err
	}
	if r.locked && r.hostID != mb.id {
		return nil, ErrRoomLocked
	}
	now := m.now()
	mb.lastSeen = now
	results := make(map[string]string, len(users))
	var notify []string
	for _, u := range users {
		id := u.User.ID
		if id == "" || id == mb.p.User.ID {
			continue
		}
		if m.userInRoomLocked(r, id) {
			results[id] = InviteAlready
			continue
		}
		if r.invites[id] == nil && len(r.invites) >= maxInvitesPerRoom {
			return results, ErrRoomFull
		}
		r.invites[id] = &invite{user: u, from: mb.p, at: now}
		results[id] = InviteSent
		notify = append(notify, id)
	}
	if len(notify) > 0 {
		m.notifyInvitesLocked(notify)
		m.publishLocked(r, now)
	}
	return results, nil
}

// Invites returns userID's pending invites, newest first.
func (m *Manager) Invites(userID string) []Invite {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.cfg.Enabled {
		return []Invite{}
	}
	out := []Invite{}
	for _, r := range m.rooms {
		inv := r.invites[userID]
		if inv == nil {
			continue
		}
		out = append(out, Invite{
			RoomID:          r.id,
			Code:            r.code,
			ItemID:          r.itemID,
			State:           r.state,
			FromUserID:      inv.from.User.ID,
			FromDisplayName: inv.from.User.DisplayName,
			FromAvatarURL:   inv.from.AvatarURL,
			FromAvatarIcon:  inv.from.User.AvatarIcon,
			MemberCount:     len(r.members),
			InvitedAt:       inv.at,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].InvitedAt.After(out[j].InvitedAt) })
	return out
}

// AcceptInvite joins the room p's user was invited to, even if it's locked.
func (m *Manager) AcceptInvite(ctx context.Context, p Participant, roomID string) (RoomState, string, error) {
	return m.join(ctx, p, func() *room { return m.rooms[roomID] }, true)
}

// DeclineInvite drops userID's invite to a room.
func (m *Manager) DeclineInvite(userID, roomID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[roomID]
	if r == nil || r.invites[userID] == nil {
		return ErrNotFound
	}
	delete(r.invites, userID)
	m.notifyInvitesLocked([]string{userID})
	m.publishLocked(r, m.now())
	return nil
}

// RoomUserIDs returns the user IDs of a room's members other than exceptUserID.
func (m *Manager) RoomUserIDs(roomID, exceptUserID string) []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rooms[roomID]
	if r == nil {
		return nil
	}
	seen := map[string]bool{exceptUserID: true}
	var out []string
	for _, mb := range r.members {
		if id := mb.p.User.ID; !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func (m *Manager) userInRoomLocked(r *room, userID string) bool {
	for _, mb := range r.members {
		if mb.p.User.ID == userID {
			return true
		}
	}
	return false
}

// expireInvitesLocked drops stale invites and those whose invitee has since joined. It reports
// whether the room's snapshot changed.
func (m *Manager) expireInvitesLocked(r *room, now time.Time) bool {
	var gone []string
	for id, inv := range r.invites {
		if now.Sub(inv.at) > inviteTTL || m.userInRoomLocked(r, id) {
			delete(r.invites, id)
			gone = append(gone, id)
		}
	}
	m.notifyInvitesLocked(gone)
	return len(gone) > 0
}

func (m *Manager) notifyInvitesLocked(userIDs []string) {
	if m.onInvites == nil || len(userIDs) == 0 {
		return
	}
	ids := append([]string(nil), userIDs...)
	go m.onInvites(ids)
}

func (r *room) inviteesSnapshot() []RoomInvitee {
	out := make([]RoomInvitee, 0, len(r.invites))
	for _, inv := range r.invites {
		out = append(out, RoomInvitee{
			UserID:      inv.user.User.ID,
			DisplayName: inv.user.User.DisplayName,
			AvatarURL:   inv.user.AvatarURL,
			AvatarIcon:  inv.user.User.AvatarIcon,
			InvitedBy:   inv.from.User.DisplayName,
			InvitedAt:   inv.at,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].InvitedAt.Before(out[j].InvitedAt) })
	return out
}
