package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/notifications"
)

type NotificationChannelsListResponse struct {
	Body struct {
		Channels        []notifications.Channel         `json:"channels"`
		AvailableEvents []notifications.EventDefinition `json:"available_events"`
	}
}

type NotificationChannelResponse struct {
	Body notifications.Channel
}

type CreateNotificationChannelInput struct {
	Body struct {
		Name     string                      `json:"name" minLength:"1" maxLength:"80"`
		Provider string                      `json:"provider" enum:"discord,ntfy,pushover,smtp,webhook"`
		Enabled  *bool                       `json:"enabled,omitempty"`
		Events   []string                    `json:"events"`
		Config   notifications.ChannelConfig `json:"config"`
	}
}

type UpdateNotificationChannelInput struct {
	ID   string `path:"id"`
	Body struct {
		Name    *string                      `json:"name,omitempty" minLength:"1" maxLength:"80"`
		Enabled *bool                        `json:"enabled,omitempty"`
		Events  *[]string                    `json:"events,omitempty"`
		Config  *notifications.ChannelConfig `json:"config,omitempty"`
	}
}

type NotificationChannelIDInput struct {
	ID string `path:"id"`
}

type TestNotificationChannelResponse struct {
	Body notifications.TestResult
}

func registerNotificationAdminRoutes(api huma.API, notifSvc *notifications.Service, runtimeNet *runtimeNetwork) {
	huma.Register(api, huma.Operation{
		OperationID: "admin-list-notification-channels",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/notifications",
		Summary:     "List configured outbound notification channels (admin only)",
		Tags:        []string{"Admin", "Notifications"},
	}, func(ctx context.Context, _ *struct{}) (*NotificationChannelsListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if notifSvc == nil {
			return nil, huma.Error503ServiceUnavailable("notifications service unavailable")
		}
		channels, err := notifSvc.ListChannels(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list notification channels", err)
		}
		out := &NotificationChannelsListResponse{}
		out.Body.Channels = channels
		out.Body.AvailableEvents = notifications.AvailableEvents()
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-create-notification-channel",
		Method:        http.MethodPost,
		Path:          "/api/v1/admin/notifications",
		Summary:       "Create an outbound notification channel (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Admin", "Notifications"},
	}, func(ctx context.Context, in *CreateNotificationChannelInput) (*NotificationChannelResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if notifSvc == nil {
			return nil, huma.Error503ServiceUnavailable("notifications service unavailable")
		}
		enabled := true
		if in.Body.Enabled != nil {
			enabled = *in.Body.Enabled
		}
		ch, err := notifSvc.CreateChannel(ctx, user, in.Body.Name, in.Body.Provider, enabled, in.Body.Events, in.Body.Config, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapNotificationError(err)
		}
		return &NotificationChannelResponse{Body: ch}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-notification-channel",
		Method:      http.MethodPatch,
		Path:        "/api/v1/admin/notifications/{id}",
		Summary:     "Update an outbound notification channel (admin only)",
		Tags:        []string{"Admin", "Notifications"},
	}, func(ctx context.Context, in *UpdateNotificationChannelInput) (*NotificationChannelResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if notifSvc == nil {
			return nil, huma.Error503ServiceUnavailable("notifications service unavailable")
		}
		ch, err := notifSvc.UpdateChannel(ctx, user, in.ID, in.Body.Name, in.Body.Enabled, in.Body.Events, in.Body.Config, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapNotificationError(err)
		}
		return &NotificationChannelResponse{Body: ch}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-delete-notification-channel",
		Method:        http.MethodDelete,
		Path:          "/api/v1/admin/notifications/{id}",
		Summary:       "Delete an outbound notification channel (admin only)",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Admin", "Notifications"},
	}, func(ctx context.Context, in *NotificationChannelIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if notifSvc == nil {
			return nil, huma.Error503ServiceUnavailable("notifications service unavailable")
		}
		if err := notifSvc.DeleteChannel(ctx, user, in.ID, clientIPFromContext(ctx)); err != nil {
			return nil, mapNotificationError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-test-notification-channel",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/notifications/{id}/test",
		Summary:     "Send a test notification to a saved channel (admin only)",
		Tags:        []string{"Admin", "Notifications"},
	}, func(ctx context.Context, in *NotificationChannelIDInput) (*TestNotificationChannelResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if notifSvc == nil {
			return nil, huma.Error503ServiceUnavailable("notifications service unavailable")
		}
		pubURL := ""
		if runtimeNet != nil {
			pubURL = runtimeNet.PublicURL()
		}
		res, err := notifSvc.TestChannel(ctx, user, in.ID, pubURL, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapNotificationError(err)
		}
		return &TestNotificationChannelResponse{Body: res}, nil
	})
}

func mapNotificationError(err error) error {
	switch {
	case errors.Is(err, notifications.ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, notifications.ErrValidation), errors.Is(err, notifications.ErrAddressNotAllowed):
		return huma.Error400BadRequest(err.Error())
	default:
		return huma.Error500InternalServerError("notification operation failed", err)
	}
}
