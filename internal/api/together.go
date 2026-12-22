package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/together"
)

// watchTogetherConfigKey stores the admin settings in server_settings.
const watchTogetherConfigKey = "watch_together_config"

// NewTogetherManager builds the Watch Together room manager. Rooms end when ctx is cancelled.
func NewTogetherManager(ctx context.Context, st *store.Store, hub *events.Hub) *together.Manager {
	m := together.NewManager(ctx, together.Options{
		Access: togetherAccess(st),
		OnInvitesChanged: func(userIDs []string) {
			for _, id := range userIDs {
				hub.Publish(events.Event{Type: events.TypeTogetherInvites, UserID: id})
			}
		},
	})
	if st != nil {
		if raw, err := st.GetSetting(ctx, watchTogetherConfigKey); err == nil && strings.TrimSpace(raw) != "" {
			cfg := together.DefaultConfig()
			if json.Unmarshal([]byte(raw), &cfg) == nil {
				_ = m.SetConfig(cfg)
			}
		}
	}
	return m
}

// togetherAccess applies the same library ACL and content-rating checks as playback negotiation.
func togetherAccess(st *store.Store) together.AccessFunc {
	return func(ctx context.Context, user store.User, itemID string) (together.ItemInfo, error) {
		if st == nil {
			return together.ItemInfo{}, together.ErrItemUnavailable
		}
		item, err := st.GetMediaItem(ctx, itemID)
		if err != nil {
			return together.ItemInfo{}, together.ErrItemUnavailable
		}
		if ok, err := st.CanUserAccessLibrary(ctx, user, item.LibraryID); err != nil || !ok {
			return together.ItemInfo{}, together.ErrItemUnavailable
		}
		if ok, err := st.CanUserAccessItemRating(ctx, user, item); err != nil || !ok {
			return together.ItemInfo{}, together.ErrItemUnavailable
		}
		return together.ItemInfo{DurationMS: item.DurationMS}, nil
	}
}

type TogetherRoomResponseBody struct {
	Room together.RoomState `json:"room"`
	// MemberID is the caller's own membership in the room.
	MemberID string `json:"member_id"`
}

type TogetherRoomResponse struct {
	Body TogetherRoomResponseBody
}

type TogetherSnapshotResponse struct {
	Body together.RoomState
}

type TogetherOverviewResponse struct {
	Body struct {
		// Current is the room this session is in, if any.
		Current *TogetherRoomResponseBody `json:"current,omitempty"`
		// Joinable lists rooms hosted within the caller's household that they may join.
		Joinable []together.RoomSummary `json:"joinable"`
		// Invites lists rooms people have invited the caller to, newest first.
		Invites []together.Invite `json:"invites"`
	}
}

type CreateTogetherRoomInput struct {
	Body struct {
		ItemID          string `json:"item_id" minLength:"1"`
		StartPositionMS int64  `json:"start_position_ms,omitempty" minimum:"0"`
		// Rooms open in the lobby, paused at start_position_ms, until everyone presses Start
		// (control action `ready`) or the host starts it (`start`).
		ControlMode string `json:"control_mode,omitempty" enum:"everyone,host"`
		WaitForAll  *bool  `json:"wait_for_all,omitempty"`
	}
}

type JoinTogetherRoomInput struct {
	Body struct {
		Code string `json:"code" minLength:"1" maxLength:"32"`
	}
}

type TogetherRoomIDInput struct {
	ID string `path:"id"`
}

type UpdateTogetherRoomInput struct {
	ID   string `path:"id"`
	Body struct {
		ControlMode *string `json:"control_mode,omitempty" enum:"everyone,host"`
		WaitForAll  *bool   `json:"wait_for_all,omitempty"`
		Locked      *bool   `json:"locked,omitempty"`
	}
}

type TogetherControlInput struct {
	ID   string `path:"id"`
	Body struct {
		// Action: play/pause/seek/set_item steer playback (subject to the control mode). In the
		// lobby, ready/unready are a member's Start vote (anyone; play/pause count as votes
		// there too) and start begins it without waiting for every vote (host only).
		Action string `json:"action" enum:"play,pause,seek,set_item,ready,unready,start"`
		// PositionMS is required for seek; optional for set_item (start point) and pause (the
		// frame the pauser sees, honoured when within 2s of the shared timeline).
		PositionMS *int64 `json:"position_ms,omitempty"`
		ItemID     string `json:"item_id,omitempty"`
		// BaseSeq rejects the command (409) if the room changed since the client last saw it.
		BaseSeq uint64 `json:"base_seq,omitempty"`
	}
}

type TogetherHeartbeatInput struct {
	ID   string `path:"id"`
	Body struct {
		Status     string `json:"status" enum:"loading,ready,buffering"`
		PositionMS int64  `json:"position_ms"`
		Epoch      uint64 `json:"epoch"`
		// Optional: apps that don't send it are never marked as failed.
		PlaybackFailed bool `json:"playback_failed,omitempty" doc:"This player has stopped with an error and is not trying any more"`
	}
}

type TogetherHeartbeatResponse struct {
	Body together.HeartbeatAck
}

type RemoveTogetherMemberInput struct {
	ID       string `path:"id"`
	MemberID string `path:"member_id" doc:"Member ID, or \"me\" to leave"`
}

type AdminTogetherResponse struct {
	Body struct {
		Config together.WatchTogetherConfig `json:"config"`
		Rooms  []together.RoomState         `json:"rooms"`
	}
}

type UpdateTogetherConfigInput struct {
	Body together.WatchTogetherConfig
}

type TogetherConfigResponse struct {
	Body together.WatchTogetherConfig
}

func togetherParticipant(ctx context.Context) (together.Participant, error) {
	user, sess, ok := currentPrincipal(ctx)
	if !ok {
		return together.Participant{}, huma.Error401Unauthorized("authentication required")
	}
	return together.Participant{
		SessionID:   sess.ID,
		User:        user,
		AvatarURL:   avatarURLFor(user),
		HouseholdID: user.HouseholdOwnerID(),
	}, nil
}

func mapTogetherError(err error) error {
	switch {
	case errors.Is(err, together.ErrDisabled):
		return huma.Error403Forbidden("Watch Together is turned off on this server")
	case errors.Is(err, together.ErrNotFound):
		return huma.Error404NotFound("that Watch Together room doesn't exist or has ended")
	case errors.Is(err, together.ErrNotMember):
		return huma.Error403Forbidden("you aren't in this room")
	case errors.Is(err, together.ErrNotPermitted):
		return huma.Error403Forbidden("only the host can do that")
	case errors.Is(err, together.ErrConflict):
		return huma.Error409Conflict("the room changed; try again")
	case errors.Is(err, together.ErrRoomFull):
		return huma.Error409Conflict("this room is full")
	case errors.Is(err, together.ErrRoomLocked):
		return huma.Error403Forbidden("the host has locked this room")
	case errors.Is(err, together.ErrTooManyRooms):
		return huma.Error429TooManyRequests("too many Watch Together rooms are active")
	case errors.Is(err, together.ErrItemUnavailable):
		return huma.Error403Forbidden("this title isn't available to your profile")
	case errors.Is(err, together.ErrInvalid):
		return huma.Error422UnprocessableEntity("invalid Watch Together request")
	default:
		return huma.Error500InternalServerError("watch together error", err)
	}
}

func registerTogetherRoutes(r chi.Router, api huma.API, st *store.Store, mgr *together.Manager, edgeGuard *security.EdgeGuard) {
	registerTogetherPeopleRoutes(api, st, mgr, edgeGuard)
	huma.Register(api, huma.Operation{
		OperationID: "get-together-overview",
		Method:      http.MethodGet,
		Path:        "/api/v1/together",
		Summary:     "Get your current Watch Together room and rooms you can join in your household",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, _ *struct{}) (*TogetherOverviewResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		out := &TogetherOverviewResponse{}
		if snap, memberID, ok := mgr.Current(p.SessionID); ok {
			out.Body.Current = &TogetherRoomResponseBody{Room: snap, MemberID: memberID}
		}
		out.Body.Joinable = []together.RoomSummary{}
		out.Body.Invites = mgr.Invites(p.User.ID)
		if mgr.Config().Enabled {
			out.Body.Joinable = mgr.List(ctx, p)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-together-room",
		Method:        http.MethodPost,
		Path:          "/api/v1/together",
		Summary:       "Start a Watch Together room for an item, with you as host",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusCreated,
	}, func(ctx context.Context, in *CreateTogetherRoomInput) (*TogetherRoomResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, memberID, err := mgr.Create(ctx, p, together.CreateOptions{
			ItemID:          in.Body.ItemID,
			StartPositionMS: in.Body.StartPositionMS,
			ControlMode:     in.Body.ControlMode,
			WaitForAll:      in.Body.WaitForAll,
		})
		if err != nil {
			return nil, mapTogetherError(err)
		}
		if st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "together.room_created",
				ActorID:   p.User.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("room %s for item %s", snap.ID, snap.ItemID),
			})
		}
		return &TogetherRoomResponse{Body: TogetherRoomResponseBody{Room: snap, MemberID: memberID}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "join-together-room",
		Method:      http.MethodPost,
		Path:        "/api/v1/together/join",
		Summary:     "Join a Watch Together room by its code",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *JoinTogetherRoomInput) (*TogetherRoomResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, memberID, err := mgr.Join(ctx, p, in.Body.Code)
		if err != nil {
			if errors.Is(err, together.ErrNotFound) && edgeGuard != nil {
				// Codes are short; repeated misses from one address look like guessing.
				edgeGuard.RecordAbuse(clientIPFromContext(ctx), "watch together code guessing", 1)
			}
			return nil, mapTogetherError(err)
		}
		recordTogetherCompanions(ctx, st, mgr, p.User.ID, snap.ID)
		return &TogetherRoomResponse{Body: TogetherRoomResponseBody{Room: snap, MemberID: memberID}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-together-room",
		Method:      http.MethodGet,
		Path:        "/api/v1/together/{id}",
		Summary:     "Get a Watch Together room you're in",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *TogetherRoomIDInput) (*TogetherRoomResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, memberID, err := mgr.Get(p.SessionID, in.ID)
		if err != nil {
			return nil, mapTogetherError(err)
		}
		return &TogetherRoomResponse{Body: TogetherRoomResponseBody{Room: snap, MemberID: memberID}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-together-room",
		Method:      http.MethodPatch,
		Path:        "/api/v1/together/{id}",
		Summary:     "Change room settings (host only)",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *UpdateTogetherRoomInput) (*TogetherSnapshotResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, err := mgr.UpdateSettings(p.SessionID, in.ID, together.Settings{
			ControlMode: in.Body.ControlMode,
			WaitForAll:  in.Body.WaitForAll,
			Locked:      in.Body.Locked,
		})
		if err != nil {
			return nil, mapTogetherError(err)
		}
		return &TogetherSnapshotResponse{Body: snap}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "control-together-room",
		Method:      http.MethodPost,
		Path:        "/api/v1/together/{id}/control",
		Summary:     "Play, pause, seek or change the item for everyone in the room",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *TogetherControlInput) (*TogetherSnapshotResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, err := mgr.Control(ctx, p.SessionID, in.ID, together.Control{
			Action:     in.Body.Action,
			PositionMS: in.Body.PositionMS,
			ItemID:     in.Body.ItemID,
			BaseSeq:    in.Body.BaseSeq,
		})
		if err != nil {
			return nil, mapTogetherError(err)
		}
		return &TogetherSnapshotResponse{Body: snap}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "together-heartbeat",
		Method:      http.MethodPost,
		Path:        "/api/v1/together/{id}/heartbeat",
		Summary:     "Report your player's status and position; returns server time for clock sync",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *TogetherHeartbeatInput) (*TogetherHeartbeatResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		res, err := mgr.Heartbeat(p.SessionID, in.ID, together.Heartbeat{
			Status:         in.Body.Status,
			PositionMS:     in.Body.PositionMS,
			Epoch:          in.Body.Epoch,
			PlaybackFailed: in.Body.PlaybackFailed,
		})
		if err != nil {
			return nil, mapTogetherError(err)
		}
		return &TogetherHeartbeatResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "remove-together-member",
		Method:        http.MethodDelete,
		Path:          "/api/v1/together/{id}/members/{member_id}",
		Summary:       "Leave a room (member_id \"me\") or remove another member (host only)",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *RemoveTogetherMemberInput) (*struct{}, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		if in.MemberID == "me" {
			err = mgr.Leave(p.SessionID, in.ID)
		} else {
			err = mgr.RemoveMember(p.SessionID, in.ID, in.MemberID)
		}
		if err != nil {
			return nil, mapTogetherError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-together",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/together",
		Summary:     "Get Watch Together settings and active rooms (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*AdminTogetherResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		out := &AdminTogetherResponse{}
		out.Body.Config = mgr.Config()
		out.Body.Rooms = mgr.AdminList()
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-together-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/together/config",
		Summary:     "Update Watch Together settings (admin only). Turning it off ends every room.",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateTogetherConfigInput) (*TogetherConfigResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := in.Body.Validate(); err != nil {
			return nil, huma.Error422UnprocessableEntity("max_participants must be between 2 and 16")
		}
		raw, _ := json.Marshal(in.Body)
		if st != nil {
			if err := st.SetSetting(ctx, watchTogetherConfigKey, string(raw)); err != nil {
				return nil, huma.Error500InternalServerError("failed to save Watch Together settings", err)
			}
		}
		if err := mgr.SetConfig(in.Body); err != nil {
			return nil, mapTogetherError(err)
		}
		return &TogetherConfigResponse{Body: mgr.Config()}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-end-together-room",
		Method:        http.MethodDelete,
		Path:          "/api/v1/admin/together/rooms/{id}",
		Summary:       "End a Watch Together room (admin only)",
		Tags:          []string{"Admin"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *TogetherRoomIDInput) (*struct{}, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if err := mgr.End(in.ID); err != nil {
			return nil, mapTogetherError(err)
		}
		return nil, nil
	})

	// Room updates stream as Server-Sent Events. Every `together.state` event carries the full
	// room snapshot; `together.closed` ({"reason": ...}) ends the stream.
	r.Get("/api/v1/together/{id}/events", func(w http.ResponseWriter, req *http.Request) {
		_, sess, ok := currentPrincipal(req.Context())
		if !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		sub, err := mgr.Subscribe(sess.ID, chi.URLParam(req, "id"))
		if err != nil {
			switch {
			case errors.Is(err, together.ErrNotFound):
				http.Error(w, "room not found", http.StatusNotFound)
			default:
				http.Error(w, "not a member of this room", http.StatusForbidden)
			}
			return
		}
		defer sub.Close()

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-transform")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)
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
				payload, _ := json.Marshal(map[string]string{"reason": sub.Reason()})
				_, _ = fmt.Fprintf(w, "event: together.closed\ndata: %s\n\n", payload)
				flusher.Flush()
				return
			case <-heartbeat.C:
				if _, err := fmt.Fprint(w, ": keepalive\n\n"); err != nil {
					return
				}
				flusher.Flush()
			case snap := <-sub.Updates():
				payload, err := json.Marshal(snap)
				if err != nil {
					continue
				}
				if _, err := fmt.Fprintf(w, "event: together.state\ndata: %s\n\n", payload); err != nil {
					return
				}
				flusher.Flush()
			}
		}
	})
}
