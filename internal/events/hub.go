package events

import (
	"context"
	"sync"
	"time"
)

const (
	// TypeLibraryUpdated is emitted when a library scan finishes with added, updated,
	// or removed items, or when an item/series's metadata or artwork is edited/refreshed.
	TypeLibraryUpdated = "library.updated"
	// TypeLibraryCreated is emitted when a new library is created.
	TypeLibraryCreated = "library.created"
	// TypeLibraryDeleted is emitted when a library is deleted.
	TypeLibraryDeleted = "library.deleted"
	// TypeUserStateChanged is emitted to a single user's connections when their watch
	// progress, Next Up state, or watchlist/favorites marks change.
	TypeUserStateChanged = "user.state_changed"
	// TypeTogetherInvites is emitted to a single user's connections when their pending Watch
	// Together invites change (re-fetch GET /api/v1/together).
	TypeTogetherInvites = "together.invites"
	// TypeUserNotifications is emitted to a single user's connections when their in-app
	// notifications inbox changes (re-fetch GET /api/v1/notifications).
	TypeUserNotifications = "user.notifications"

	// ReasonProgress indicates a watch progress, completion, or Next Up change.
	ReasonProgress = "progress"
	// ReasonMarks indicates a watchlist or favorites change.
	ReasonMarks = "marks"
)

const (
	subscriberBufferSize  = 32
	maxSubscribersPerUser = 16
)

// Event is a lightweight notification delivered over GET /api/v1/events.
type Event struct {
	Type      string `json:"type"`
	LibraryID string `json:"library_id,omitempty"`
	Added     int    `json:"added,omitempty"`
	Updated   int    `json:"updated,omitempty"`
	Removed   int    `json:"removed,omitempty"`
	Reason    string `json:"reason,omitempty"`

	// UserID scopes delivery to a single user when non-empty. Never serialized.
	UserID string `json:"-"`
}

// Subscription represents a single connected client receiving events from a Hub.
type Subscription struct {
	hub       *Hub
	userID    string
	createdAt time.Time
	ch        chan Event
	done      chan struct{}
	closeOnce sync.Once
}

// Events returns the read-only channel of incoming events.
func (s *Subscription) Events() <-chan Event {
	return s.ch
}

// Done is closed when the subscription is evicted, unsubscribed, or the hub shuts down.
func (s *Subscription) Done() <-chan struct{} {
	return s.done
}

func (s *Subscription) markClosed() {
	s.closeOnce.Do(func() {
		close(s.done)
	})
}

// Close unsubscribes from the hub and releases resources. Safe to call multiple times.
func (s *Subscription) Close() {
	if s == nil || s.hub == nil {
		return
	}
	s.hub.unsubscribe(s)
}

// Hub fans out catalog and user-scoped events to connected SSE clients.
// Publishing is non-blocking so slow or stalled clients never delay scanners or API handlers.
type Hub struct {
	mu     sync.RWMutex
	subs   map[*Subscription]struct{}
	byUser map[string][]*Subscription
	closed bool
}

// NewHub creates an event hub that closes all active subscriptions when ctx is canceled.
func NewHub(ctx context.Context) *Hub {
	h := &Hub{
		subs:   make(map[*Subscription]struct{}),
		byUser: make(map[string][]*Subscription),
	}
	if ctx != nil && ctx.Done() != nil {
		go func() {
			<-ctx.Done()
			h.Close()
		}()
	}
	return h
}

// Subscribe registers a new client subscription for userID.
// If the user exceeds maxSubscribersPerUser, the oldest subscription for that user is closed.
func (h *Hub) Subscribe(userID string) *Subscription {
	sub := &Subscription{
		hub:       h,
		userID:    userID,
		createdAt: time.Now(),
		ch:        make(chan Event, subscriberBufferSize),
		done:      make(chan struct{}),
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		sub.markClosed()
		return sub
	}

	h.subs[sub] = struct{}{}
	list := append(h.byUser[userID], sub)
	if len(list) > maxSubscribersPerUser {
		evicted := list[0]
		list = list[1:]
		delete(h.subs, evicted)
		evicted.markClosed()
	}
	h.byUser[userID] = list
	return sub
}

func (h *Hub) unsubscribe(sub *Subscription) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.subs[sub]; ok {
		delete(h.subs, sub)
		list := h.byUser[sub.userID]
		for i, cur := range list {
			if cur == sub {
				list = append(list[:i], list[i+1:]...)
				break
			}
		}
		if len(list) == 0 {
			delete(h.byUser, sub.userID)
		} else {
			h.byUser[sub.userID] = list
		}
	}
	sub.markClosed()
}

// Publish sends ev to matching subscribers without blocking.
// If ev.UserID is set, only that user's subscriptions receive ev.
func (h *Hub) Publish(ev Event) {
	if h == nil {
		return
	}
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.closed {
		return
	}
	if ev.UserID != "" {
		for _, sub := range h.byUser[ev.UserID] {
			select {
			case sub.ch <- ev:
			default:
			}
		}
		return
	}
	for sub := range h.subs {
		select {
		case sub.ch <- ev:
		default:
		}
	}
}

// Close terminates all active subscriptions so streaming HTTP handlers exit cleanly.
func (h *Hub) Close() {
	if h == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	for sub := range h.subs {
		sub.markClosed()
	}
	h.subs = nil
	h.byUser = nil
}
