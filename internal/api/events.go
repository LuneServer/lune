package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/store"
)

// eventHeartbeatInterval controls how often SSE keepalive comments are written.
// Tests may override this to exercise heartbeat delivery without waiting.
var eventHeartbeatInterval = 25 * time.Second

func registerEventRoutes(r chi.Router, hub *events.Hub, authSvc *auth.Service) {
	r.Get("/api/v1/events", func(w http.ResponseWriter, req *http.Request) {
		user, _, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}

		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-transform")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)

		sub := hub.Subscribe(user.ID)
		defer sub.Close()

		// Flush headers and an initial comment immediately so clients know the stream is live.
		if _, err := fmt.Fprint(w, ": connected\n\n"); err != nil {
			return
		}
		flusher.Flush()

		heartbeat := time.NewTicker(eventHeartbeatInterval)
		defer heartbeat.Stop()

		ctx := req.Context()
		for {
			select {
			case <-ctx.Done():
				return
			case <-sub.Done():
				return
			case <-heartbeat.C:
				if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
					return
				}
				flusher.Flush()
			case ev := <-sub.Events():
				out, allow := filterEventForUser(ctx, authSvc, user, ev)
				if !allow {
					continue
				}
				payload, err := json.Marshal(out)
				if err != nil {
					continue
				}
				if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", out.Type, payload); err != nil {
					return
				}
				flusher.Flush()
			}
		}
	})
}

// filterEventForUser is the part of ev that user may have, if any. A connection can outlast a change to
// what they may see, so events about libraries go by their limits now, not when they connected.
func filterEventForUser(ctx context.Context, authSvc *auth.Service, user store.User, ev events.Event) (events.Event, bool) {
	switch ev.Type {
	case events.TypeLibraryUpdated, events.TypeLibraryCreated, events.TypeLibraryDeleted:
		var err error
		if user, err = authSvc.ReloadUser(ctx, user); err != nil {
			return events.Event{}, false
		}
	}
	unrestricted := user.Role == "admin" || user.AllLibraries
	switch ev.Type {
	case events.TypeLibraryUpdated, events.TypeLibraryCreated:
		// The numbers would tell someone with a content-rating cap about titles hidden from them.
		if user.EffectiveMaxContentRating() != "" {
			ev.Added, ev.Updated, ev.Removed = 0, 0, 0
		}
		if ev.LibraryID == "" || unrestricted {
			return ev, true
		}
		// Restricted members only receive events for libraries they can access.
		allowed, err := authSvc.CanAccessLibrary(ctx, user, ev.LibraryID)
		if err != nil || !allowed {
			return events.Event{}, false
		}
		return ev, true
	case events.TypeLibraryDeleted:
		if !unrestricted {
			ev.LibraryID = ""
		}
		return ev, true
	case events.TypeUserStateChanged, events.TypeTogetherInvites, events.TypeUserNotifications:
		return ev, ev.UserID == user.ID
	default:
		return ev, true
	}
}
