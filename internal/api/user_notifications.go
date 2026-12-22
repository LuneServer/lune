package api

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/notifications"
	"github.com/LuneServer/lune/internal/store"
)

type UserNotificationDTO struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	Title      string     `json:"title"`
	Body       string     `json:"body,omitempty"`
	Severity   string     `json:"severity" enum:"info,success,warning,error"`
	ActionPath string     `json:"action_path,omitempty"`
	Read       bool       `json:"read"`
	ReadAt     *time.Time `json:"read_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
}

type ListUserNotificationsInput struct {
	Limit int `query:"limit" default:"30" minimum:"1" maximum:"50"`
}

type ListUserNotificationsResponse struct {
	Body struct {
		Notifications []UserNotificationDTO `json:"notifications"`
		UnreadCount   int                   `json:"unread_count"`
	}
}

type UserNotificationIDInput struct {
	ID string `path:"id"`
}

type ClearUserNotificationsInput struct {
	All bool `query:"all" default:"false" doc:"When true, clears both read and unread notifications; otherwise clears read notifications only"`
}

type UnreadCountResponse struct {
	Body struct {
		UnreadCount int `json:"unread_count"`
	}
}

// withoutServiceError rewrites a notification stored before requesters stopped being sent Radarr's
// or Sonarr's own error text.
func withoutServiceError(n store.UserNotification) store.UserNotification {
	if n.Kind == notifications.EventRequestApproved && strings.Contains(n.Body, ", but dispatch to ") {
		_, n.Body = notifications.RequesterMessage(n.Kind, store.MediaRequestWithUser{
			MediaRequest: store.MediaRequest{Status: store.RequestStatusFailed},
		})
	}
	return n
}

func toUserNotificationDTO(n store.UserNotification) UserNotificationDTO {
	return UserNotificationDTO{
		ID:         n.ID,
		Kind:       n.Kind,
		Title:      n.Title,
		Body:       n.Body,
		Severity:   n.Severity,
		ActionPath: n.ActionPath,
		Read:       n.ReadAt != nil,
		ReadAt:     n.ReadAt,
		CreatedAt:  n.CreatedAt,
	}
}

// requestActionPath picks where a request notification opens: the title itself once the
// requester can watch it (`/items/{id}` for a movie, `/series/{library}/{title}` for a show,
// the same SPA routes lune-web and the Apple clients resolve), else the Requests page.
func requestActionPath(ctx context.Context, st *store.Store, req store.MediaRequestWithUser) string {
	const fallback = "/requests"
	if st == nil || req.UserID == "" || req.TMDBID <= 0 {
		return fallback
	}
	user, err := st.GetUserByID(ctx, req.UserID)
	if err != nil {
		return fallback
	}
	allowed, unrestricted, err := st.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return fallback
	}
	matches, err := st.FindLocalMediaByTMDBAndType(ctx, req.MediaType, []int{req.TMDBID}, allowed, !unrestricted)
	if err != nil {
		return fallback
	}
	m, ok := matches[req.TMDBID]
	if !ok {
		return fallback
	}
	switch {
	case req.MediaType == "tv" && m.LibraryID != "" && m.SeriesTitle != "":
		return "/series/" + url.PathEscape(m.LibraryID) + "/" + url.PathEscape(m.SeriesTitle)
	case req.MediaType == "movie" && m.ItemID != "":
		return "/items/" + url.PathEscape(m.ItemID)
	}
	return fallback
}

func pushUserNotification(ctx context.Context, st *store.Store, hub *events.Hub, n store.UserNotification) {
	if st == nil || n.UserID == "" {
		return
	}
	if u, err := st.GetUserByID(ctx, n.UserID); err == nil {
		if !u.Preferences().IsNotificationsEnabled() {
			return
		}
	}
	if _, err := st.CreateUserNotification(ctx, n); err != nil {
		return
	}
	if hub != nil {
		hub.Publish(events.Event{
			Type:   events.TypeUserNotifications,
			UserID: n.UserID,
		})
	}
}

func isAdminUser(ctx context.Context, st *store.Store, userID string) bool {
	if st == nil {
		return false
	}
	u, err := st.GetUserByID(ctx, userID)
	return err == nil && u.Role == "admin"
}

func pushAdminNotifications(ctx context.Context, st *store.Store, hub *events.Hub, excludeUserID string, n store.UserNotification) {
	if st == nil {
		return
	}
	adminIDs, err := st.ListActiveAdminUserIDs(ctx)
	if err != nil {
		return
	}
	for _, adminID := range adminIDs {
		if excludeUserID != "" && adminID == excludeUserID {
			continue
		}
		item := n
		item.ID = ""
		item.UserID = adminID
		pushUserNotification(ctx, st, hub, item)
	}
}

func registerUserNotificationRoutes(api huma.API, st *store.Store, hub *events.Hub) {
	huma.Register(api, huma.Operation{
		OperationID: "list-user-notifications",
		Method:      http.MethodGet,
		Path:        "/api/v1/notifications",
		Summary:     "List in-app notifications for the current user",
		Tags:        []string{"Notifications"},
	}, func(ctx context.Context, in *ListUserNotificationsInput) (*ListUserNotificationsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		items, unread, err := st.ListUserNotifications(ctx, user.ID, in.Limit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load notifications", err)
		}
		out := &ListUserNotificationsResponse{}
		out.Body.Notifications = make([]UserNotificationDTO, 0, len(items))
		for _, n := range items {
			if user.Role != "admin" {
				n = withoutServiceError(n)
			}
			out.Body.Notifications = append(out.Body.Notifications, toUserNotificationDTO(n))
		}
		out.Body.UnreadCount = unread
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "mark-user-notification-read",
		Method:      http.MethodPost,
		Path:        "/api/v1/notifications/{id}/read",
		Summary:     "Mark a single notification as read",
		Tags:        []string{"Notifications"},
	}, func(ctx context.Context, in *UserNotificationIDInput) (*UnreadCountResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := st.MarkUserNotificationRead(ctx, user.ID, in.ID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("notification not found")
			}
			return nil, huma.Error500InternalServerError("failed to mark notification read", err)
		}
		unread, err := st.CountUnreadUserNotifications(ctx, user.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to count unread notifications", err)
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeUserNotifications, UserID: user.ID})
		}
		out := &UnreadCountResponse{}
		out.Body.UnreadCount = unread
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "mark-all-user-notifications-read",
		Method:      http.MethodPost,
		Path:        "/api/v1/notifications/read-all",
		Summary:     "Mark all notifications for the current user as read",
		Tags:        []string{"Notifications"},
	}, func(ctx context.Context, _ *struct{}) (*UnreadCountResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := st.MarkAllUserNotificationsRead(ctx, user.ID); err != nil {
			return nil, huma.Error500InternalServerError("failed to mark notifications read", err)
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeUserNotifications, UserID: user.ID})
		}
		out := &UnreadCountResponse{}
		out.Body.UnreadCount = 0
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-user-notification",
		Method:        http.MethodDelete,
		Path:          "/api/v1/notifications/{id}",
		Summary:       "Dismiss a single notification",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Notifications"},
	}, func(ctx context.Context, in *UserNotificationIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := st.DeleteUserNotification(ctx, user.ID, in.ID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("notification not found")
			}
			return nil, huma.Error500InternalServerError("failed to delete notification", err)
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeUserNotifications, UserID: user.ID})
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "clear-user-notifications",
		Method:        http.MethodDelete,
		Path:          "/api/v1/notifications",
		Summary:       "Clear read (or all) notifications for the current user",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Notifications"},
	}, func(ctx context.Context, in *ClearUserNotificationsInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if _, err := st.ClearUserNotifications(ctx, user.ID, in.All); err != nil {
			return nil, huma.Error500InternalServerError("failed to clear notifications", err)
		}
		if hub != nil {
			hub.Publish(events.Event{Type: events.TypeUserNotifications, UserID: user.ID})
		}
		return nil, nil
	})
}
