package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/notifications"
	"github.com/LuneServer/lune/internal/store"
)

type AirlockStatusResponse struct {
	Body struct {
		Enabled              bool `json:"enabled"`
		Active               bool `json:"active"`
		BlockAdminRoutes     bool `json:"block_admin_routes"`
		RequireAdminApproval bool `json:"require_admin_approval"`
		MaxDevicesPerUser    int  `json:"max_devices_per_user"`
		ActiveDeviceCount    int  `json:"active_device_count"`
		PendingDeviceCount   int  `json:"pending_device_count"`
		ActivePairingWindows int  `json:"active_pairing_windows"`
	}
}

type AirlockDevicesResponse struct {
	Body struct {
		Devices []airlock.Device `json:"devices"`
	}
}

type AirlockDeviceIDInput struct {
	ID string `path:"id"`
}

type AirlockOpenPairInput struct {
	Body struct {
		Label string `json:"label,omitempty" maxLength:"64"`
	}
}

type AdminAirlockOpenPairInput struct {
	Body struct {
		UserID     string `json:"user_id,omitempty"`
		Label      string `json:"label,omitempty" maxLength:"64"`
		TTLMinutes int    `json:"ttl_minutes,omitempty" minimum:"1" maximum:"15"`
	}
}

type AirlockOpenPairResponse struct {
	Body airlock.OpenPairResponse
}

type AdminCreateKnockInput struct {
	Body struct {
		Label          string `json:"label,omitempty" maxLength:"64"`
		UserID         string `json:"user_id,omitempty"`
		ExpiresInHours int    `json:"expires_in_hours,omitempty" default:"24" minimum:"1" maximum:"720"`
		MaxUses        int    `json:"max_uses,omitempty" default:"1" minimum:"1" maximum:"25"`
		Redirect       string `json:"redirect,omitempty" maxLength:"256"`
	}
}

type AdminCreateKnockResponse struct {
	Body struct {
		KnockPath string    `json:"knock_path"`
		ExpiresAt time.Time `json:"expires_at"`
	}
}

type AirlockActionResponse struct {
	Body struct {
		OK bool `json:"ok"`
	}
}

type RedeemPairTicketInput struct {
	Body struct {
		Code       string `json:"code" minLength:"4" maxLength:"32"`
		ClientKind string `json:"client_kind,omitempty" enum:"web,app" default:"app"`
		ClientName string `json:"client_name,omitempty" maxLength:"64"`
	}
}

func registerAirlockRoutes(
	r chi.Router,
	api huma.API,
	runtimeNet *runtimeNetwork,
	st *store.Store,
	authSvc *auth.Service,
	notif *notifications.Service,
	hub *events.Hub,
	airlockCtrl AirlockController,
	airlockSecret []byte,
) {
	// Internal signed event hook called exclusively by lune-airlock over the Unix socket.
	r.Post("/_internal/airlock-event", func(w http.ResponseWriter, req *http.Request) {
		if len(airlockSecret) < 16 {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		body, err := io.ReadAll(io.LimitReader(req.Body, 32<<10))
		if err != nil || !airlock.VerifyControl(airlockSecret, http.MethodPost, "/_internal/airlock-event", req.Header.Get(airlock.HeaderAirlockCtrl), body, time.Now().UTC()) {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		var ev airlock.Event
		if json.Unmarshal(body, &ev) != nil || ev.Kind == "" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		ctx := req.Context()
		if st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: ev.Kind,
				ActorID:   ev.UserID,
				ClientIP:  ev.ClientIP,
				Detail:    ev.Detail,
			})
		}
		switch ev.Kind {
		case "airlock.device_admitted", "airlock.device_pending", "airlock.pair_locked":
			if authSvc != nil && ev.DeviceID != "" && ev.UserID != "" && ev.PairCodeHash != "" && (ev.Kind == "airlock.device_pending" || ev.Kind == "airlock.device_admitted") {
				authSvc.BindPairTicketDevice(ev.UserID, ev.PairCodeHash, ev.DeviceID, ev.Kind == "airlock.device_pending")
			}
			nEv := notifications.BuildAirlockDeviceEvent(ev.Kind, ev.Label, ev.Username, ev.ClientIP, ev.Detail, runtimeNet.PublicURL())
			if notif != nil {
				notif.Notify(nEv)
			}
			pushAdminNotifications(ctx, st, hub, "", store.UserNotification{
				Kind:       notifications.EventSecurityAirlockDevice,
				Title:      nEv.Title,
				Body:       nEv.Message,
				Severity:   nEv.Severity,
				ActionPath: "/console/network",
			})
		case "airlock.device_revoked":
			if authSvc != nil && ev.DeviceID != "" {
				authSvc.CancelPairTicketForDevice(ev.DeviceID)
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-airlock-status",
		Method:      http.MethodGet,
		Path:        "/api/v1/airlock/status",
		Summary:     "Get Airlock status",
		Tags:        []string{"Airlock"},
	}, func(ctx context.Context, _ *struct{}) (*AirlockStatusResponse, error) {
		if _, _, ok := currentPrincipal(ctx); !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		out := &AirlockStatusResponse{}
		out.Body.Enabled = runtimeNet != nil && runtimeNet.AirlockEnabled()
		if airlockCtrl != nil {
			if st, err := airlockCtrl.Status(ctx); err == nil {
				out.Body.Active = st.Active
				out.Body.BlockAdminRoutes = st.BlockAdminRoutes
				out.Body.RequireAdminApproval = st.RequireAdminApproval
				out.Body.MaxDevicesPerUser = st.MaxDevicesPerUser
				out.Body.ActiveDeviceCount = st.ActiveDeviceCount
				out.Body.PendingDeviceCount = st.PendingDeviceCount
				out.Body.ActivePairingWindows = st.ActivePairingWindows
			}
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-my-airlock-devices",
		Method:      http.MethodGet,
		Path:        "/api/v1/airlock/devices",
		Summary:     "List the current user's Airlock admitted devices",
		Tags:        []string{"Airlock"},
	}, func(ctx context.Context, _ *struct{}) (*AirlockDevicesResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		out := &AirlockDevicesResponse{}
		out.Body.Devices = []airlock.Device{}
		if airlockCtrl == nil {
			return out, nil
		}
		devs, err := airlockCtrl.ListDevices(ctx, actor.ID)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Airlock is unavailable")
		}
		if devs != nil {
			out.Body.Devices = publicAirlockDevices(devs)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "open-airlock-pair",
		Method:        http.MethodPost,
		Path:          "/api/v1/airlock/pair",
		Summary:       "Open a short-lived Airlock pairing code to admit a new TV, phone, or browser",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Airlock"},
	}, func(ctx context.Context, in *AirlockOpenPairInput) (*AirlockOpenPairResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if airlockCtrl == nil {
			return nil, huma.Error400BadRequest("Airlock is not active")
		}
		label := strings.TrimSpace(in.Body.Label)
		res, err := airlockCtrl.OpenPair(ctx, airlock.OpenPairRequest{
			UserID:        actor.ID,
			Username:      actor.Username,
			Label:         label,
			AdminApproved: actor.Role == "admin",
		})
		if err != nil {
			if errors.Is(err, airlock.ErrDeviceLimitReached) {
				return nil, huma.Error403Forbidden(err.Error())
			}
			return nil, huma.Error503ServiceUnavailable("failed to open Airlock pairing window")
		}
		if authSvc != nil {
			ticketExp := res.ExpiresAt
			pendingApproval := false
			if stAirlock, err := airlockCtrl.Status(ctx); err == nil && stAirlock.RequireAdminApproval && actor.Role != "admin" {
				pendingApproval = true
				ticketExp = time.Now().UTC().Add(24 * time.Hour)
			}
			authSvc.CreatePairTicket(actor.ID, res.Code, label, actor.ID, actor.Username, ticketExp, pendingApproval)
		}
		return &AirlockOpenPairResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "redeem-pair-ticket",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/pair/redeem",
		Summary:     "Exchange a one-code Airlock pairing code for a Lune user session",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *RedeemPairTicketInput) (*AuthResponse, error) {
		if authSvc == nil {
			return nil, huma.Error500InternalServerError("auth service unavailable")
		}
		devID := airlockDeviceFromContext(ctx)
		if devID == "" {
			return nil, huma.Error403Forbidden("one-code pairing sign-in must come through Airlock from the paired device")
		}
		if airlockCtrl == nil {
			return nil, huma.Error503ServiceUnavailable("Airlock is unavailable")
		}
		kind := in.Body.ClientKind
		if kind == "" {
			kind = "app"
		}
		res, meta, err := authSvc.RedeemPairTicket(
			ctx,
			in.Body.Code,
			kind,
			in.Body.ClientName,
			clientIPFromContext(ctx),
			userAgentFromContext(ctx),
			devID,
			func(userID, boundDeviceID, codeHash string) error {
				if boundDeviceID != "" && boundDeviceID != devID {
					return auth.ErrForbidden
				}
				devs, err := airlockCtrl.ListDevices(ctx, userID)
				if err != nil {
					return huma.Error503ServiceUnavailable("Airlock is unavailable")
				}
				for _, d := range devs {
					if d.ID != devID || !d.Active() || d.UserID != userID {
						continue
					}
					// Not bound yet (Airlock's admission event may still be in flight): accept only
					// the device Airlock recorded as having used this exact code.
					if boundDeviceID == "" && (d.PairCodeHash == "" || d.PairCodeHash != codeHash) {
						return auth.ErrForbidden
					}
					return nil
				}
				return auth.ErrForbidden
			},
		)
		if err != nil {
			var se huma.StatusError
			if errors.As(err, &se) {
				return nil, se
			}
			return nil, pairRedeemError(err)
		}
		if meta.IssuedByID != "" && meta.IssuedByID != res.User.ID {
			pushUserNotification(ctx, st, hub, store.UserNotification{
				UserID:     res.User.ID,
				Kind:       notifications.EventSecurityAirlockDevice,
				Title:      "New Device Signed In by Administrator",
				Body:       fmt.Sprintf("@%s created a one-time pairing code that signed %q into your account.", meta.IssuedByUsername, res.Session.ClientName),
				Severity:   "info",
				ActionPath: "/pair",
			})
		}
		return buildAuthResponse(res, kind == "web", useSecureCookie(ctx, runtimeNet)), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "revoke-my-airlock-device",
		Method:      http.MethodDelete,
		Path:        "/api/v1/airlock/devices/{id}",
		Summary:     "Revoke one of the current user's Airlock devices",
		Tags:        []string{"Airlock"},
	}, func(ctx context.Context, in *AirlockDeviceIDInput) (*AirlockActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if airlockCtrl == nil {
			return nil, huma.Error400BadRequest("Airlock is not active")
		}
		devs, err := airlockCtrl.ListDevices(ctx, actor.ID)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Airlock is unavailable")
		}
		owned := false
		for _, d := range devs {
			if d.ID == in.ID {
				owned = true
				break
			}
		}
		if !owned {
			return nil, huma.Error404NotFound("device not found")
		}
		if err := airlockCtrl.RevokeDevice(ctx, in.ID, "revoked by user"); err != nil {
			if errors.Is(err, airlock.ErrDeviceNotFound) {
				return nil, huma.Error404NotFound("device not found")
			}
			return nil, huma.Error503ServiceUnavailable("failed to revoke device")
		}
		out := &AirlockActionResponse{}
		out.Body.OK = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-airlock-devices",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/airlock/devices",
		Summary:     "List all Airlock admitted and pending devices (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*AirlockDevicesResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		out := &AirlockDevicesResponse{}
		out.Body.Devices = []airlock.Device{}
		if airlockCtrl == nil {
			return out, nil
		}
		devs, err := airlockCtrl.ListDevices(ctx, "")
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Airlock is unavailable")
		}
		if devs != nil {
			out.Body.Devices = publicAirlockDevices(devs)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-approve-airlock-device",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/airlock/devices/{id}/approve",
		Summary:     "Approve a pending Airlock device (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AirlockDeviceIDInput) (*AirlockActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if airlockCtrl == nil {
			return nil, huma.Error400BadRequest("Airlock is not active")
		}
		if err := airlockCtrl.ApproveDevice(ctx, in.ID); err != nil {
			if errors.Is(err, airlock.ErrDeviceNotFound) {
				return nil, huma.Error404NotFound("device not found")
			}
			return nil, huma.Error503ServiceUnavailable("failed to approve device")
		}
		if st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.airlock_device_approved",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("approved Airlock device %s", in.ID),
			})
		}
		out := &AirlockActionResponse{}
		out.Body.OK = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-revoke-airlock-device",
		Method:      http.MethodDelete,
		Path:        "/api/v1/admin/airlock/devices/{id}",
		Summary:     "Revoke any Airlock device and immediately invalidate its stream passes (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AirlockDeviceIDInput) (*AirlockActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if airlockCtrl == nil {
			return nil, huma.Error400BadRequest("Airlock is not active")
		}
		if err := airlockCtrl.RevokeDevice(ctx, in.ID, "revoked by admin"); err != nil {
			if errors.Is(err, airlock.ErrDeviceNotFound) {
				return nil, huma.Error404NotFound("device not found")
			}
			return nil, huma.Error503ServiceUnavailable("failed to revoke device")
		}
		if st != nil {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.airlock_device_revoked",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("revoked Airlock device %s", in.ID),
			})
		}
		out := &AirlockActionResponse{}
		out.Body.OK = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-open-airlock-pair",
		Method:        http.MethodPost,
		Path:          "/api/v1/admin/airlock/pair",
		Summary:       "Open an admin-approved Airlock pairing code for a user's TV or device (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Admin"},
	}, func(ctx context.Context, in *AdminAirlockOpenPairInput) (*AirlockOpenPairResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if airlockCtrl == nil {
			return nil, huma.Error400BadRequest("Airlock is not active")
		}
		targetID := strings.TrimSpace(in.Body.UserID)
		targetName := actor.Username
		if targetID == "" {
			targetID = actor.ID
		} else if st != nil {
			u, err := st.GetUserByID(ctx, targetID)
			if err != nil {
				return nil, huma.Error404NotFound("user not found")
			}
			targetName = u.Username
		}
		ttlSec := int(airlock.DefaultPairingTTL / time.Second)
		if in.Body.TTLMinutes > 0 {
			ttlSec = in.Body.TTLMinutes * 60
		}
		label := strings.TrimSpace(in.Body.Label)
		res, err := airlockCtrl.OpenPair(ctx, airlock.OpenPairRequest{
			UserID:        targetID,
			Username:      targetName,
			Label:         label,
			TTLSeconds:    ttlSec,
			AdminApproved: true,
		})
		if err != nil {
			if errors.Is(err, airlock.ErrDeviceLimitReached) {
				return nil, huma.Error403Forbidden(err.Error())
			}
			return nil, huma.Error503ServiceUnavailable("failed to open Airlock pairing window")
		}
		if authSvc != nil {
			authSvc.CreatePairTicket(targetID, res.Code, label, actor.ID, actor.Username, res.ExpiresAt, false)
		}
		if st != nil && targetID != actor.ID {
			_ = st.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.airlock_pair_opened",
				ActorID:   actor.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("opened admin-approved Airlock pairing & sign-in code for @%s", targetName),
			})
		}
		return &AirlockOpenPairResponse{Body: res}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-create-airlock-knock",
		Method:        http.MethodPost,
		Path:          "/api/v1/admin/airlock/knock",
		Summary:       "Create a one-time preview-safe Airlock knock link to admit a browser (admin only)",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Admin"},
	}, func(ctx context.Context, in *AdminCreateKnockInput) (*AdminCreateKnockResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if len(airlockSecret) < 16 {
			return nil, huma.Error400BadRequest("Airlock secret is not configured")
		}
		targetID := strings.TrimSpace(in.Body.UserID)
		targetName := ""
		if targetID != "" && st != nil {
			u, err := st.GetUserByID(ctx, targetID)
			if err != nil {
				return nil, huma.Error404NotFound("user not found")
			}
			targetName = u.Username
		}
		hours := in.Body.ExpiresInHours
		if hours <= 0 {
			hours = 24
		}
		maxUses := in.Body.MaxUses
		if maxUses <= 0 {
			maxUses = 1
		}
		exp := time.Now().UTC().Add(time.Duration(hours) * time.Hour)
		tok, err := airlock.SignKnock(airlockSecret, airlock.KnockClaims{
			Kind:      "admit",
			Label:     strings.TrimSpace(in.Body.Label),
			UserID:    targetID,
			Username:  targetName,
			Redirect:  airlock.SafeRedirectPath(in.Body.Redirect),
			MaxUses:   maxUses,
			ExpiresAt: exp,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to sign knock link", err)
		}
		out := &AdminCreateKnockResponse{}
		out.Body.KnockPath = "/_airlock/knock/" + tok
		out.Body.ExpiresAt = exp
		return out, nil
	})
}

// publicAirlockDevices hides Airlock-internal fields (the pairing-code hash) from API responses.
func publicAirlockDevices(devs []airlock.Device) []airlock.Device {
	for i := range devs {
		devs[i].PairCodeHash = ""
	}
	return devs
}

// pairRedeemError maps one-code sign-in failures to stable codes in X-Lune-Pair-Error, keeping
// human-readable text in detail. None of them is 401, so clients never treat a failed code as an
// expired session.
func pairRedeemError(err error) error {
	withCode := func(e huma.StatusError, code string) error {
		return huma.ErrorWithHeaders(e, http.Header{"X-Lune-Pair-Error": []string{code}})
	}
	switch {
	case errors.Is(err, auth.ErrPairTicketInvalid):
		return withCode(huma.Error400BadRequest("This pairing code is invalid, expired, or already used."), "pair_ticket_invalid")
	case errors.Is(err, auth.ErrPairTicketWrongDevice):
		return withCode(huma.Error403Forbidden("This pairing code was used by a different device."), "pair_ticket_wrong_device")
	case errors.Is(err, auth.ErrAccountDisabled):
		return withCode(huma.Error403Forbidden("This account is disabled."), "account_disabled")
	}
	return mapAuthError(err)
}
