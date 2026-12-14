package api

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"strconv"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

type UserDTO struct {
	ID                  string                `json:"id"`
	Username            string                `json:"username"`
	DisplayName         string                `json:"display_name"`
	Role                string                `json:"role"`
	AvatarURL           string                `json:"avatar_url,omitempty"`
	AvatarIcon          string                `json:"avatar_icon,omitempty"`
	AllLibraries        bool                  `json:"all_libraries"`
	CanRequest          bool                  `json:"can_request"`
	AutoApproveRequests bool                  `json:"auto_approve_requests"`
	TOTPEnabled         bool                  `json:"totp_enabled"`
	TOTPRequired        bool                  `json:"totp_required"`
	MaxContentRating    string                `json:"max_content_rating,omitempty"`
	IsKids              bool                  `json:"is_kids"`
	HasPIN              bool                  `json:"has_pin"`
	IsManaged           bool                  `json:"is_managed"`
	HouseholdVisible    bool                  `json:"household_visible"`
	Preferences         store.UserPreferences `json:"preferences"`
}

type ProfileSummaryDTO struct {
	ID               string `json:"id"`
	DisplayName      string `json:"display_name"`
	AvatarURL        string `json:"avatar_url,omitempty"`
	AvatarIcon       string `json:"avatar_icon,omitempty"`
	IsKids           bool   `json:"is_kids"`
	HasPIN           bool   `json:"has_pin"`
	IsManaged        bool   `json:"is_managed"`
	MaxContentRating string `json:"max_content_rating,omitempty"`
	Current          bool   `json:"current"`
	// SwitchRequires says what the caller must send to switch to this profile: "" (nothing),
	// "pin" (this profile's PIN), "owner_pin" (the household owner's PIN, sent as pin) or
	// "owner_password" (the household owner's password).
	SwitchRequires string `json:"switch_requires,omitempty" enum:"pin,owner_pin,owner_password"`
}

type ProfileSummaryResponse struct {
	Body ProfileSummaryDTO
}

type ProfilesListResponse struct {
	Body struct {
		Profiles []ProfileSummaryDTO `json:"profiles"`
	}
}

type CreateHouseholdProfileInput struct {
	Body struct {
		DisplayName      string   `json:"display_name" minLength:"1" maxLength:"64"`
		AvatarIcon       *string  `json:"avatar_icon,omitempty" maxLength:"32"`
		IsKids           bool     `json:"is_kids,omitempty"`
		MaxContentRating string   `json:"max_content_rating,omitempty" maxLength:"16"`
		PIN              string   `json:"pin,omitempty" maxLength:"8"`
		AllLibraries     *bool    `json:"all_libraries,omitempty"`
		LibraryIDs       []string `json:"library_ids,omitempty"`
	}
}

type UpdateHouseholdProfileInput struct {
	ID   string `path:"id"`
	Body struct {
		DisplayName      *string   `json:"display_name,omitempty" minLength:"1" maxLength:"64"`
		AvatarIcon       *string   `json:"avatar_icon,omitempty" maxLength:"32"`
		IsKids           *bool     `json:"is_kids,omitempty"`
		MaxContentRating *string   `json:"max_content_rating,omitempty" maxLength:"16"`
		PIN              *string   `json:"pin,omitempty" maxLength:"8"`
		AllLibraries     *bool     `json:"all_libraries,omitempty"`
		LibraryIDs       *[]string `json:"library_ids,omitempty"`
	}
}

type ProfileIDInput struct {
	ID string `path:"id"`
}

type SwitchProfileInput struct {
	Body struct {
		ProfileID  string `json:"profile_id" minLength:"1"`
		PIN        string `json:"pin,omitempty" maxLength:"8"`
		Password   string `json:"password,omitempty" maxLength:"1024" doc:"Household owner's password, when switch_requires is owner_password"`
		ClientKind string `json:"client_kind,omitempty" enum:"web,app"`
		ClientName string `json:"client_name,omitempty" maxLength:"64"`
	}
}

type SessionDTO struct {
	ID         string    `json:"id"`
	ClientName string    `json:"client_name"`
	ClientKind string    `json:"client_kind"`
	IPAddress  string    `json:"ip_address"`
	ExpiresAt  time.Time `json:"expires_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	Current    bool      `json:"current"`
}

type AuditEventDTO struct {
	ID        int64     `json:"id"`
	EventType string    `json:"event_type"`
	ActorID   string    `json:"actor_id,omitempty"`
	ClientIP  string    `json:"client_ip"`
	Detail    string    `json:"detail"`
	CreatedAt time.Time `json:"created_at"`
}

type SetupInput struct {
	Body struct {
		Username    string `json:"username" minLength:"2" maxLength:"64"`
		DisplayName string `json:"display_name,omitempty" maxLength:"64"`
		Password    string `json:"password" minLength:"8" maxLength:"128"`
		// SetupToken is the one-time setup code from the server log. It is required unless the
		// request comes from the local network to a server in local mode (see
		// system/info setup_token_required).
		SetupToken string `json:"setup_token,omitempty" maxLength:"64"`
	}
}

type LoginInput struct {
	Body struct {
		Username   string `json:"username" minLength:"1"`
		Password   string `json:"password" minLength:"1" maxLength:"256"`
		TOTPCode   string `json:"totp_code,omitempty" maxLength:"32"`
		ClientKind string `json:"client_kind,omitempty" enum:"web,app" default:"web"`
		ClientName string `json:"client_name,omitempty" maxLength:"64"`
	}
}

type AuthResponse struct {
	SetCookie http.Cookie `header:"Set-Cookie"`
	Body      struct {
		User         UserDTO   `json:"user"`
		SessionID    string    `json:"session_id"`
		AccessToken  string    `json:"access_token,omitempty"`
		RefreshToken string    `json:"refresh_token,omitempty"`
		ExpiresAt    time.Time `json:"expires_at"`
	}
}

type RefreshInput struct {
	Body struct {
		RefreshToken string `json:"refresh_token" minLength:"1"`
	}
}

type TokenResponse struct {
	Body struct {
		User         UserDTO   `json:"user"`
		SessionID    string    `json:"session_id"`
		AccessToken  string    `json:"access_token"`
		RefreshToken string    `json:"refresh_token"`
		ExpiresAt    time.Time `json:"expires_at"`
	}
}

type LogoutResponse struct {
	SetCookie http.Cookie `header:"Set-Cookie"`
	Body      struct {
		Revoked bool `json:"revoked"`
	}
}

type MeResponse struct {
	Body struct {
		User    UserDTO    `json:"user"`
		Session SessionDTO `json:"session"`
	}
}

type SessionsResponse struct {
	Body struct {
		Sessions []SessionDTO `json:"sessions"`
	}
}

type RevokeSessionInput struct {
	ID string `path:"id"`
}

type RevokeSessionsResponse struct {
	Body struct {
		RevokedCount int64 `json:"revoked_count"`
	}
}

type DeviceStartInput struct {
	Body struct {
		ClientName string `json:"client_name,omitempty" maxLength:"64"`
	}
}

type DeviceStartResponse struct {
	Body struct {
		DeviceCode string `json:"device_code"`
		UserCode   string `json:"user_code" example:"K7MP-4WQX"`
		ExpiresIn  int    `json:"expires_in"`
		Interval   int    `json:"interval"`
	}
}

type DeviceApproveInput struct {
	Body struct {
		UserCode string `json:"user_code" minLength:"8" maxLength:"12"`
	}
}

type DeviceApproveResponse struct {
	Body struct {
		Approved bool `json:"approved"`
	}
}

// DeviceLookupResponse describes the device behind a pairing code so the approver can confirm
// it is theirs before approving.
type DeviceLookupResponse struct {
	Body struct {
		UserCode    string    `json:"user_code"`
		ClientName  string    `json:"client_name"`
		ClientIP    string    `json:"client_ip"`
		RequestedAt time.Time `json:"requested_at"`
		ExpiresAt   time.Time `json:"expires_at"`
		// SameNetwork is true when the device asked from the approver's own address or both are
		// on the local network. A code from somewhere else deserves a second look.
		SameNetwork bool `json:"same_network"`
	}
}

type DeviceDenyResponse struct {
	Body struct {
		Denied bool `json:"denied"`
	}
}

type DeviceTokenInput struct {
	Body struct {
		DeviceCode string `json:"device_code" minLength:"1"`
	}
}

type AuditListInput struct {
	Limit int `query:"limit" default:"50" minimum:"1" maximum:"200"`
}

type AuditListResponse struct {
	Body struct {
		Events []AuditEventDTO `json:"events"`
	}
}

type DismissedAlertsResponse struct {
	Body struct {
		DismissedIDs []string `json:"dismissed_ids"`
	}
}

type DismissAlertsInput struct {
	Body struct {
		IDs []string `json:"ids" minItems:"1" maxItems:"200"`
	}
}

func registerAuthRoutes(api huma.API, runtimeNet *runtimeNetwork, authSvc *auth.Service) {
	huma.Register(api, huma.Operation{
		OperationID:   "setup-admin",
		Method:        http.MethodPost,
		Path:          "/api/v1/setup",
		Summary:       "Create initial administrator account",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Auth"},
	}, func(ctx context.Context, in *SetupInput) (*AuthResponse, error) {
		res, err := authSvc.SetupAdminWithToken(ctx, in.Body.Username, in.Body.DisplayName, in.Body.Password,
			in.Body.SetupToken, setupTokenRequired(ctx, runtimeNet), clientIPFromContext(ctx), userAgentFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return buildAuthResponse(res, true, useSecureCookie(ctx, runtimeNet)), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-login",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/login",
		Summary:     "Authenticate with username and password",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *LoginInput) (*AuthResponse, error) {
		kind := in.Body.ClientKind
		if kind == "" {
			kind = "web"
		}
		res, err := authSvc.LoginWithTOTP(ctx, in.Body.Username, in.Body.Password, in.Body.TOTPCode, kind, in.Body.ClientName, clientIPFromContext(ctx), userAgentFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return buildAuthResponse(res, kind == "web", useSecureCookie(ctx, runtimeNet)), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-refresh",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/refresh",
		Summary:     "Rotate native app access and refresh tokens",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *RefreshInput) (*TokenResponse, error) {
		res, err := authSvc.Refresh(ctx, in.Body.RefreshToken, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return buildTokenResponse(res), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-logout",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/logout",
		Summary:     "Revoke current session and clear cookie",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, _ *struct{}) (*LogoutResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := authSvc.RevokeSession(ctx, user, sess.ID, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		out := &LogoutResponse{
			SetCookie: http.Cookie{
				Name:     sessionCookieName,
				Value:    "",
				Path:     "/",
				HttpOnly: true,
				Secure:   useSecureCookie(ctx, runtimeNet),
				SameSite: http.SameSiteLaxMode,
				MaxAge:   -1,
			},
		}
		out.Body.Revoked = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-me",
		Method:      http.MethodGet,
		Path:        "/api/v1/auth/me",
		Summary:     "Get current authenticated user and session",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, _ *struct{}) (*MeResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		out := &MeResponse{}
		out.Body.User = toUserDTO(user)
		out.Body.Session = toSessionDTO(sess, sess.ID)
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-list-sessions",
		Method:      http.MethodGet,
		Path:        "/api/v1/auth/sessions",
		Summary:     "List active sessions for the current user",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, _ *struct{}) (*SessionsResponse, error) {
		user, curSess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		sessions, err := authSvc.ListSessions(ctx, user.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list sessions", err)
		}
		out := &SessionsResponse{}
		out.Body.Sessions = make([]SessionDTO, 0, len(sessions))
		for _, s := range sessions {
			out.Body.Sessions = append(out.Body.Sessions, toSessionDTO(s, curSess.ID))
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "auth-revoke-session",
		Method:        http.MethodDelete,
		Path:          "/api/v1/auth/sessions/{id}",
		Summary:       "Revoke a specific session",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Auth"},
	}, func(ctx context.Context, in *RevokeSessionInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := authSvc.RevokeSession(ctx, user, in.ID, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-revoke-other-sessions",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/sessions/revoke-others",
		Summary:     "Revoke all other active sessions for the current user",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, _ *struct{}) (*RevokeSessionsResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		n, err := authSvc.RevokeOtherSessions(ctx, user, sess.ID, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		out := &RevokeSessionsResponse{}
		out.Body.RevokedCount = n
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-device-start",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/device",
		Summary:     "Start RFC 8628 device login for TV/mobile apps",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *DeviceStartInput) (*DeviceStartResponse, error) {
		res, err := authSvc.StartDeviceFlow(ctx, in.Body.ClientName, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		out := &DeviceStartResponse{}
		out.Body.DeviceCode = res.DeviceCode
		out.Body.UserCode = res.UserCode
		out.Body.ExpiresIn = res.ExpiresIn
		out.Body.Interval = res.Interval
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-device-approve",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/device/approve",
		Summary:     "Approve a pending TV/mobile device login code",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *DeviceApproveInput) (*DeviceApproveResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := authSvc.ApproveDeviceFlow(ctx, user, in.Body.UserCode, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		out := &DeviceApproveResponse{}
		out.Body.Approved = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-device-lookup",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/device/lookup",
		Summary:     "Show which device is asking to sign in with a code, before approving it",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *DeviceApproveInput) (*DeviceLookupResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		dev, err := authSvc.LookupDeviceFlow(ctx, user, in.Body.UserCode, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		out := &DeviceLookupResponse{}
		out.Body.UserCode = dev.UserCode
		out.Body.ClientName = dev.ClientName
		out.Body.ClientIP = dev.ClientIP
		out.Body.RequestedAt = dev.RequestedAt
		out.Body.ExpiresAt = dev.ExpiresAt
		out.Body.SameNetwork = sameNetwork(clientIPFromContext(ctx), dev.ClientIP)
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-device-deny",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/device/deny",
		Summary:     "Reject a pending device login code",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *DeviceApproveInput) (*DeviceDenyResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := authSvc.DenyDeviceFlow(ctx, user, in.Body.UserCode, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		out := &DeviceDenyResponse{}
		out.Body.Denied = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "auth-device-token",
		Method:      http.MethodPost,
		Path:        "/api/v1/auth/device/token",
		Summary:     "Poll for completion of an RFC 8628 device login",
		Tags:        []string{"Auth"},
	}, func(ctx context.Context, in *DeviceTokenInput) (*TokenResponse, error) {
		res, err := authSvc.PollDeviceFlow(ctx, in.Body.DeviceCode, clientIPFromContext(ctx), userAgentFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return buildTokenResponse(res), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "profiles-list",
		Method:      http.MethodGet,
		Path:        "/api/v1/profiles",
		Summary:     "List household profiles available for fast switching",
		Tags:        []string{"Profiles"},
	}, func(ctx context.Context, _ *struct{}) (*ProfilesListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		profiles, err := authSvc.ListHouseholdProfiles(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list household profiles", err)
		}
		var owner store.User
		for _, p := range profiles {
			if !p.IsManaged() {
				owner = p
				break
			}
		}
		out := &ProfilesListResponse{}
		out.Body.Profiles = make([]ProfileSummaryDTO, 0, len(profiles))
		for _, p := range profiles {
			dto := toProfileSummaryDTO(p, user.ID)
			dto.SwitchRequires = auth.SwitchRequirementFor(user, owner, p)
			out.Body.Profiles = append(out.Body.Profiles, dto)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "profiles-create",
		Method:        http.MethodPost,
		Path:          "/api/v1/profiles",
		Summary:       "Create a managed profile in the current user's household",
		DefaultStatus: http.StatusCreated,
		Tags:          []string{"Profiles"},
	}, func(ctx context.Context, in *CreateHouseholdProfileInput) (*ProfileSummaryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		created, err := authSvc.CreateHouseholdProfile(ctx, user, auth.CreateHouseholdProfileRequest{
			DisplayName:      in.Body.DisplayName,
			AvatarIcon:       in.Body.AvatarIcon,
			IsKids:           in.Body.IsKids,
			MaxContentRating: in.Body.MaxContentRating,
			PIN:              in.Body.PIN,
			AllLibraries:     in.Body.AllLibraries,
			LibraryIDs:       in.Body.LibraryIDs,
		}, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return &ProfileSummaryResponse{Body: toProfileSummaryDTO(created, user.ID)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "profiles-update",
		Method:      http.MethodPatch,
		Path:        "/api/v1/profiles/{id}",
		Summary:     "Update a managed profile in the current user's household",
		Tags:        []string{"Profiles"},
	}, func(ctx context.Context, in *UpdateHouseholdProfileInput) (*ProfileSummaryResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		updated, err := authSvc.UpdateHouseholdProfile(ctx, user, in.ID, auth.UpdateHouseholdProfileRequest{
			DisplayName:      in.Body.DisplayName,
			AvatarIcon:       in.Body.AvatarIcon,
			IsKids:           in.Body.IsKids,
			MaxContentRating: in.Body.MaxContentRating,
			PIN:              in.Body.PIN,
			AllLibraries:     in.Body.AllLibraries,
			LibraryIDs:       in.Body.LibraryIDs,
		}, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return &ProfileSummaryResponse{Body: toProfileSummaryDTO(updated, user.ID)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "profiles-delete",
		Method:        http.MethodDelete,
		Path:          "/api/v1/profiles/{id}",
		Summary:       "Delete a managed profile in the current user's household",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Profiles"},
	}, func(ctx context.Context, in *ProfileIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := authSvc.DeleteHouseholdProfile(ctx, user, in.ID, clientIPFromContext(ctx)); err != nil {
			return nil, mapAuthError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "profiles-switch",
		Method:      http.MethodPost,
		Path:        "/api/v1/profiles/switch",
		Summary:     "Switch the current session to another household profile",
		Tags:        []string{"Profiles"},
	}, func(ctx context.Context, in *SwitchProfileInput) (*AuthResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		res, err := authSvc.SwitchProfile(ctx, user, sess, in.Body.ProfileID, in.Body.PIN, in.Body.Password, in.Body.ClientKind, in.Body.ClientName, clientIPFromContext(ctx), userAgentFromContext(ctx))
		if err != nil {
			return nil, mapAuthError(err)
		}
		return buildAuthResponse(res, res.Session.ClientKind == "web", useSecureCookie(ctx, runtimeNet)), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-audit",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/audit",
		Summary:     "List recent security and authentication audit events (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *AuditListInput) (*AuditListResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		events, err := authSvc.ListAuditEvents(ctx, in.Limit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list audit events", err)
		}
		out := &AuditListResponse{}
		out.Body.Events = make([]AuditEventDTO, 0, len(events))
		for _, ev := range events {
			out.Body.Events = append(out.Body.Events, AuditEventDTO{
				ID:        ev.ID,
				EventType: ev.EventType,
				ActorID:   ev.ActorID,
				ClientIP:  ev.ClientIP,
				Detail:    ev.Detail,
				CreatedAt: ev.CreatedAt,
			})
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-dismissed-alerts",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/alerts/dismissed",
		Summary:     "List dismissed console alert IDs (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*DismissedAlertsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		ids, err := authSvc.GetDismissedAlerts(ctx)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load dismissed alerts", err)
		}
		out := &DismissedAlertsResponse{}
		out.Body.DismissedIDs = ids
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-dismiss-alerts",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/alerts/dismiss",
		Summary:     "Dismiss one or more console system alerts (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *DismissAlertsInput) (*DismissedAlertsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		ids, err := authSvc.DismissAlerts(ctx, in.Body.IDs)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to dismiss alerts", err)
		}
		out := &DismissedAlertsResponse{}
		out.Body.DismissedIDs = ids
		return out, nil
	})
}

func buildAuthResponse(res auth.AuthResult, setCookie, secure bool) *AuthResponse {
	out := &AuthResponse{}
	out.Body.User = toUserDTO(res.User)
	out.Body.SessionID = res.Session.ID
	out.Body.ExpiresAt = res.Session.ExpiresAt

	if setCookie {
		out.SetCookie = http.Cookie{
			Name:     sessionCookieName,
			Value:    res.AccessToken,
			Path:     "/",
			HttpOnly: true,
			Secure:   secure,
			SameSite: http.SameSiteLaxMode,
			Expires:  res.Session.ExpiresAt,
		}
	} else {
		out.Body.AccessToken = res.AccessToken
		out.Body.RefreshToken = res.RefreshToken
	}
	return out
}

func buildTokenResponse(res auth.AuthResult) *TokenResponse {
	out := &TokenResponse{}
	out.Body.User = toUserDTO(res.User)
	out.Body.SessionID = res.Session.ID
	out.Body.AccessToken = res.AccessToken
	out.Body.RefreshToken = res.RefreshToken
	out.Body.ExpiresAt = res.Session.ExpiresAt
	return out
}

func avatarURLFor(u store.User) string {
	if u.AvatarPath == "" {
		return ""
	}
	return "/api/v1/users/" + u.ID + "/avatar"
}

func toProfileSummaryDTO(p store.User, currentID string) ProfileSummaryDTO {
	return ProfileSummaryDTO{
		ID:               p.ID,
		DisplayName:      p.DisplayName,
		AvatarURL:        avatarURLFor(p),
		AvatarIcon:       store.EffectiveAvatarIcon(p.AvatarIcon),
		IsKids:           p.IsKids,
		HasPIN:           p.HasPIN(),
		IsManaged:        p.IsManaged(),
		MaxContentRating: p.EffectiveMaxContentRating(),
		Current:          p.ID == currentID,
	}
}

func toUserDTO(u store.User) UserDTO {
	return UserDTO{
		ID:                  u.ID,
		Username:            u.Username,
		DisplayName:         u.DisplayName,
		Role:                u.Role,
		AvatarURL:           avatarURLFor(u),
		AvatarIcon:          store.EffectiveAvatarIcon(u.AvatarIcon),
		AllLibraries:        u.HasUnrestrictedLibraryAccess(),
		CanRequest:          u.Role == "admin" || (!u.IsKids && u.CanRequest),
		AutoApproveRequests: u.Role == "admin" || (!u.IsKids && u.AutoApproveRequests),
		TOTPEnabled:         u.TOTPEnabled,
		TOTPRequired:        u.TOTPRequired,
		MaxContentRating:    u.EffectiveMaxContentRating(),
		IsKids:              u.IsKids,
		HasPIN:              u.HasPIN(),
		IsManaged:           u.IsManaged(),
		HouseholdVisible:    u.HouseholdVisible,
		Preferences:         u.Preferences(),
	}
}

func toSessionDTO(s store.Session, currentID string) SessionDTO {
	return SessionDTO{
		ID:         s.ID,
		ClientName: s.ClientName,
		ClientKind: s.ClientKind,
		IPAddress:  s.IPAddress,
		ExpiresAt:  s.ExpiresAt,
		LastSeenAt: s.LastSeenAt,
		Current:    s.ID == currentID,
	}
}

// profileAuthError is a 401 for a profile PIN/owner-approval challenge. X-Lune-Profile-Auth-Error
// names the case (pin_required, invalid_pin, owner_pin_required, owner_password_required,
// invalid_owner_password, current_pin_required, invalid_current_password) so clients never
// mistake it for an expired session; X-Lune-PIN-Required and X-Lune-Owner-Auth-Required are
// kept for older clients.
func profileAuthError(detail, code, pinRequired, ownerAuth string) error {
	h := http.Header{"X-Lune-Profile-Auth-Error": []string{code}}
	if pinRequired != "" {
		h.Set("X-Lune-PIN-Required", pinRequired)
	}
	if ownerAuth != "" {
		h.Set("X-Lune-Owner-Auth-Required", ownerAuth)
	}
	return huma.ErrorWithHeaders(huma.Error401Unauthorized(detail), h)
}

// setupTokenRequired reports whether first-run setup must present the setup code. Only a
// server in local mode, reached directly from the local network, can be set up without it:
// behind a proxy, over ACME, or via Tailscale the peer address cannot vouch for the client.
func setupTokenRequired(ctx context.Context, runtimeNet *runtimeNetwork) bool {
	if runtimeNet == nil {
		return true
	}
	switch runtimeNet.EffectiveMode() {
	case config.EdgeModeLocal, config.EdgeModeDev:
	default:
		return true
	}
	addr, err := netip.ParseAddr(clientIPFromContext(ctx))
	if err != nil {
		return true
	}
	return !security.IsPrivateOrLocalIP(addr)
}

// sameNetwork reports whether two client addresses look like the same household: identical,
// or both on the local network. It is a hint for the device approval prompt, not a check.
func sameNetwork(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	if a == b {
		return true
	}
	pa, errA := netip.ParseAddr(a)
	pb, errB := netip.ParseAddr(b)
	if errA != nil || errB != nil {
		return false
	}
	return security.IsPrivateOrLocalIP(pa) && security.IsPrivateOrLocalIP(pb)
}

func mapAuthError(err error) error {
	if errors.Is(err, auth.ErrServerBusy) {
		return huma.ErrorWithHeaders(
			huma.Error503ServiceUnavailable(err.Error()),
			http.Header{"Retry-After": []string{"2"}},
		)
	}
	var rlErr *auth.RateLimitError
	if errors.As(err, &rlErr) {
		secs := int(rlErr.RetryAfter.Seconds())
		if secs < 1 {
			secs = 1
		}
		return huma.ErrorWithHeaders(
			huma.Error429TooManyRequests(rlErr.Error()),
			http.Header{"Retry-After": []string{strconv.Itoa(secs)}},
		)
	}

	switch {
	case errors.Is(err, auth.ErrSetupTokenRequired):
		return huma.ErrorWithHeaders(
			huma.Error401Unauthorized("setup code required: find it in the server log"),
			http.Header{"X-Lune-Setup-Token-Required": []string{"true"}},
		)
	case errors.Is(err, auth.ErrInvalidSetupToken):
		return huma.Error403Forbidden("invalid setup code")
	case errors.Is(err, auth.ErrSetupCompleted):
		return huma.Error409Conflict("initial setup has already been completed")
	case errors.Is(err, auth.ErrPairTicketInvalid):
		// Deliberately not 401: clients must not treat this as an expired session and try to refresh.
		return huma.Error400BadRequest("pair_ticket_invalid")
	case errors.Is(err, auth.ErrPairTicketWrongDevice):
		return huma.Error403Forbidden("pair_ticket_wrong_device")
	case errors.Is(err, auth.ErrInvalidCredentials):
		return huma.Error401Unauthorized("invalid username or password")
	case errors.Is(err, auth.ErrTOTPRequired):
		return huma.ErrorWithHeaders(
			huma.Error401Unauthorized("two-factor authentication code required"),
			http.Header{"X-Lune-TOTP-Required": []string{"true"}},
		)
	case errors.Is(err, auth.ErrInvalidTOTPCode):
		return huma.Error401Unauthorized("invalid two-factor authentication code")
	case errors.Is(err, auth.ErrOwnerPINRequired):
		return profileAuthError("household owner PIN required", "owner_pin_required", "true", "pin")
	case errors.Is(err, auth.ErrOwnerPasswordRequired):
		return profileAuthError("household owner password required", "owner_password_required", "", "password")
	case errors.Is(err, auth.ErrInvalidOwnerPassword):
		return profileAuthError("invalid household owner password", "invalid_owner_password", "", "")
	case errors.Is(err, auth.ErrCurrentPINRequired):
		return profileAuthError("current PIN or password required to change the PIN", "current_pin_required", "true", "")
	case errors.Is(err, auth.ErrInvalidCurrentPassword):
		return profileAuthError("invalid current password", "invalid_current_password", "", "")
	case errors.Is(err, auth.ErrPINRequired):
		return profileAuthError("profile PIN required", "pin_required", "true", "")
	case errors.Is(err, auth.ErrInvalidPIN):
		return profileAuthError("invalid profile PIN", "invalid_pin", "", "")
	case errors.Is(err, auth.ErrAccountDisabled):
		return huma.Error403Forbidden("account is disabled")
	case errors.Is(err, auth.ErrUnauthorized):
		return huma.Error401Unauthorized("authentication required")
	case errors.Is(err, auth.ErrForbidden):
		return huma.Error403Forbidden("insufficient permissions")
	case errors.Is(err, auth.ErrNotFound):
		return huma.Error404NotFound("resource not found")
	case errors.Is(err, auth.ErrConflict):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, auth.ErrDevicePending):
		return huma.Error428PreconditionRequired("authorization_pending")
	case errors.Is(err, auth.ErrDeviceExpired):
		return huma.Error410Gone("expired_token")
	case errors.Is(err, auth.ErrDeviceDenied):
		return huma.Error403Forbidden("access_denied")
	case errors.Is(err, auth.ErrInviteExpired):
		return huma.Error410Gone("invite has expired")
	case errors.Is(err, auth.ErrInviteRevoked):
		return huma.Error410Gone("invite has been revoked")
	case errors.Is(err, auth.ErrInviteExhausted):
		return huma.Error410Gone("invite has already been used")
	case errors.Is(err, auth.ErrPayloadTooLarge):
		return huma.Error413RequestEntityTooLarge(err.Error())
	case errors.Is(err, auth.ErrValidation):
		return huma.Error422UnprocessableEntity(err.Error())
	default:
		return huma.Error500InternalServerError("internal authentication error", err)
	}
}
