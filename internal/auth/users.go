package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/store"
)

const (
	MaxAvatarBytes                 = 2 << 20 // 2 MiB
	MaxManagedProfilesPerHousehold = 10
	dismissedAlertsKey             = "dismissed_console_alerts"
	maxStoredDismissedAlerts       = 500
	// MaxRemoteBitrateCap bounds the per-user remote bitrate cap (1 Gbps).
	MaxRemoteBitrateCap int64 = 1_000_000_000
)

// UserDetail combines a user record with its explicit library grants and live session count.
type UserDetail struct {
	User           store.User
	LibraryIDs     []string
	ActiveSessions int
}

// CreateUserRequest defines inputs for admin user creation with library permissions.
type CreateUserRequest struct {
	Username         string
	DisplayName      string
	Password         string
	Role             string
	AllLibraries     *bool
	LibraryIDs       []string
	TOTPRequired     bool
	MaxContentRating string
	IsKids           bool
	HouseholdVisible *bool
	PIN              string
}

// UpdateUserRequest defines inputs for admin user modification.
type UpdateUserRequest struct {
	DisplayName         *string
	AvatarIcon          *string
	Role                *string
	Disabled            *bool
	Password            *string
	AllLibraries        *bool
	LibraryIDs          *[]string
	CanRequest          *bool
	AutoApproveRequests *bool
	TOTPRequired        *bool
	MaxContentRating    *string
	IsKids              *bool
	HouseholdVisible    *bool
	PIN                 *string
	// RemoteMaxBitrate caps remote playback in bits/s; 0 clears the cap.
	RemoteMaxBitrate *int64
}

// CreateHouseholdProfileRequest defines inputs for a household owner creating a managed profile.
type CreateHouseholdProfileRequest struct {
	DisplayName      string
	AvatarIcon       *string
	IsKids           bool
	MaxContentRating string
	PIN              string
	AllLibraries     *bool
	LibraryIDs       []string
}

// UpdateHouseholdProfileRequest defines inputs for a household owner updating a managed profile.
type UpdateHouseholdProfileRequest struct {
	DisplayName      *string
	AvatarIcon       *string
	IsKids           *bool
	MaxContentRating *string
	PIN              *string
	AllLibraries     *bool
	LibraryIDs       *[]string
}

// CreateInviteRequest defines inputs for creating a user invitation link.
type CreateInviteRequest struct {
	Label          string
	Role           string
	AllLibraries   *bool
	LibraryIDs     []string
	RequireTOTP    bool
	MaxUses        int
	ExpiresInHours int
}

// CreatedInvite pairs the stored invite record with the raw one-time token.
type CreatedInvite struct {
	Invite store.UserInvite
	Token  string
}

// InviteStatus computes the human-readable lifecycle state of an invite.
func InviteStatus(inv store.UserInvite, now time.Time) string {
	if inv.RevokedAt != nil {
		return "revoked"
	}
	if !inv.ExpiresAt.After(now) {
		return "expired"
	}
	if inv.UseCount >= inv.MaxUses {
		return "exhausted"
	}
	return "active"
}

// Now returns the service clock in UTC.
func (s *Service) Now() time.Time {
	return s.now().UTC()
}

// GetUserDetail fetches a user together with its library grants and active session count.
func (s *Service) GetUserDetail(ctx context.Context, userID string) (UserDetail, error) {
	u, err := s.store.GetUserByID(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return UserDetail{}, ErrNotFound
		}
		return UserDetail{}, err
	}
	if u.IsManaged() {
		if owner, err := s.store.GetUserByID(ctx, u.OwnerID); err == nil {
			if ownerMax := owner.EffectiveMaxContentRating(); ownerMax != "" {
				u.MaxContentRating = store.StricterContentRating(u.EffectiveMaxContentRating(), ownerMax)
			}
		}
	}
	libIDs, unrestricted, err := s.store.AccessibleLibraryIDs(ctx, u)
	if err != nil {
		return UserDetail{}, err
	}
	if unrestricted {
		libIDs = []string{}
	}
	sessions, err := s.store.CountActiveSessionsForUser(ctx, userID, s.now().UTC())
	if err != nil {
		return UserDetail{}, err
	}
	return UserDetail{
		User:           u,
		LibraryIDs:     libIDs,
		ActiveSessions: sessions,
	}, nil
}

// ListUsersDetailed returns all user accounts enriched with library grants and active session counts.
func (s *Service) ListUsersDetailed(ctx context.Context) ([]UserDetail, error) {
	users, err := s.store.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	allLibs, err := s.store.GetAllUserLibraryIDs(ctx)
	if err != nil {
		return nil, err
	}
	sessCounts, err := s.store.CountActiveSessionsByUser(ctx, s.now().UTC())
	if err != nil {
		return nil, err
	}

	out := make([]UserDetail, 0, len(users))
	for _, u := range users {
		libIDs := allLibs[u.ID]
		if libIDs == nil || u.HasUnrestrictedLibraryAccess() {
			libIDs = []string{}
		}
		out = append(out, UserDetail{
			User:           u,
			LibraryIDs:     libIDs,
			ActiveSessions: sessCounts[u.ID],
		})
	}
	return out, nil
}

// CreateUserWithAccess creates a new user account with role and library access policy.
func (s *Service) CreateUserWithAccess(ctx context.Context, actor store.User, req CreateUserRequest, clientIP string) (UserDetail, error) {
	username, err := validateUsername(req.Username)
	if err != nil {
		return UserDetail{}, err
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = username
	}
	if len(displayName) > 64 {
		return UserDetail{}, fmt.Errorf("%w: display_name must be at most 64 characters", ErrValidation)
	}

	role := strings.TrimSpace(req.Role)
	if role == "" {
		role = "member"
	}
	if role != "admin" && role != "member" {
		return UserDetail{}, fmt.Errorf("%w: role must be 'admin' or 'member'", ErrValidation)
	}
	if req.IsKids && role == "admin" {
		return UserDetail{}, fmt.Errorf("%w: kids profiles cannot have administrator role", ErrValidation)
	}

	maxRating, ok := store.NormalizeMaxContentRating(req.MaxContentRating)
	if !ok {
		return UserDetail{}, fmt.Errorf("%w: max_content_rating must be empty or one of G, PG, PG-13, R, NC-17", ErrValidation)
	}
	if role == "admin" {
		maxRating = ""
	} else if req.IsKids && maxRating == "" {
		maxRating = store.DefaultKidsMaxContentRating
	}

	householdVisible := true
	if req.HouseholdVisible != nil {
		householdVisible = *req.HouseholdVisible
	}

	var pinHash string
	if pin := strings.TrimSpace(req.PIN); pin != "" {
		var pinErr error
		pinHash, pinErr = HashPIN(pin)
		if pinErr != nil {
			return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, pinErr)
		}
	}

	allLibraries := true
	if req.AllLibraries != nil {
		allLibraries = *req.AllLibraries
	}
	if role == "admin" {
		allLibraries = true
	}

	var libIDs []string
	if !allLibraries {
		libIDs, err = s.validateLibraryIDs(ctx, req.LibraryIDs)
		if err != nil {
			return UserDetail{}, err
		}
	}

	hash, err := HashPassword(req.Password)
	if err != nil {
		return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	u := store.User{
		ID:               uuid.NewString(),
		Username:         username,
		DisplayName:      displayName,
		PasswordHash:     hash,
		Role:             role,
		AllLibraries:     allLibraries,
		TOTPRequired:     req.TOTPRequired,
		MaxContentRating: maxRating,
		IsKids:           req.IsKids,
		PINHash:          pinHash,
		HouseholdVisible: householdVisible,
	}
	if err := s.store.CreateUserWithLibraries(ctx, u, libIDs); err != nil {
		if errors.Is(err, store.ErrAlreadyExists) {
			return UserDetail{}, fmt.Errorf("%w: username already exists", ErrConflict)
		}
		return UserDetail{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.user_created",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("created %s user %q", role, username),
	})
	return s.GetUserDetail(ctx, u.ID)
}

// UpdateUserDetailed updates display_name, role, disabled state, password, and library permissions.
func (s *Service) UpdateUserDetailed(ctx context.Context, actor store.User, targetID string, req UpdateUserRequest, clientIP string) (UserDetail, error) {
	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return UserDetail{}, ErrNotFound
		}
		return UserDetail{}, err
	}

	var upd store.AdminUserUpdate
	var auditEvents []store.AuditEvent

	if req.DisplayName != nil {
		dn := strings.TrimSpace(*req.DisplayName)
		if len(dn) < 1 || len(dn) > 64 {
			return UserDetail{}, fmt.Errorf("%w: display_name must be between 1 and 64 characters", ErrValidation)
		}
		upd.DisplayName = &dn
	}
	if req.AvatarIcon != nil {
		icon, err := store.NormalizeAvatarIcon(*req.AvatarIcon)
		if err != nil {
			return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
		upd.AvatarIcon = &icon
	}

	effectiveRole := target.Role
	if target.IsManaged() {
		// Managed profiles are passwordless and reachable by household switching, so they must
		// never become administrators or gain a password (which could never be used to log in).
		if req.Role != nil && strings.TrimSpace(*req.Role) == "admin" {
			return UserDetail{}, fmt.Errorf("%w: managed profiles cannot have the administrator role", ErrValidation)
		}
		if req.Password != nil && *req.Password != "" {
			return UserDetail{}, fmt.Errorf("%w: managed profiles have no password", ErrValidation)
		}
	}
	if req.Role != nil {
		role := strings.TrimSpace(*req.Role)
		if role != "admin" && role != "member" {
			return UserDetail{}, fmt.Errorf("%w: role must be 'admin' or 'member'", ErrValidation)
		}
		if role != target.Role {
			if target.ID == actor.ID && role != "admin" {
				return UserDetail{}, fmt.Errorf("%w: cannot demote your own administrator account", ErrValidation)
			}
			if target.Role == "admin" && role != "admin" && !target.Disabled {
				if admins, err := s.store.CountActiveAdmins(ctx); err == nil && admins <= 1 {
					return UserDetail{}, fmt.Errorf("%w: cannot demote the last active administrator", ErrValidation)
				}
			}
			upd.Role = &role
			effectiveRole = role
			auditEvents = append(auditEvents, store.AuditEvent{
				EventType: "admin.user_role_changed",
				ActorID:   actor.ID,
				ClientIP:  clientIP,
				Detail:    fmt.Sprintf("changed role for %q from %s to %s", target.Username, target.Role, role),
			})
		}
	}

	if req.Disabled != nil {
		if *req.Disabled && target.ID == actor.ID {
			return UserDetail{}, fmt.Errorf("%w: cannot disable your own account", ErrValidation)
		}
		if *req.Disabled && target.Role == "admin" && !target.Disabled {
			if admins, err := s.store.CountActiveAdmins(ctx); err == nil && admins <= 1 {
				return UserDetail{}, fmt.Errorf("%w: cannot disable the last active administrator", ErrValidation)
			}
		}
		upd.Disabled = req.Disabled
		evType := "admin.user_enabled"
		if *req.Disabled {
			evType = "admin.user_disabled"
		}
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: evType,
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("updated user %q", target.Username),
		})
	}

	if req.Password != nil && *req.Password != "" {
		hash, err := HashPassword(*req.Password)
		if err != nil {
			return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
		upd.PasswordHash = &hash
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: "admin.password_reset",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("reset password for %q", target.Username),
		})
	}

	if effectiveRole == "admin" {
		if !target.AllLibraries || req.AllLibraries != nil || req.LibraryIDs != nil {
			allTrue := true
			upd.AllLibraries = &allTrue
		}
	} else {
		effectiveAll := target.AllLibraries
		if req.AllLibraries != nil {
			effectiveAll = *req.AllLibraries
			upd.AllLibraries = req.AllLibraries
		}
		if req.LibraryIDs != nil {
			if effectiveAll {
				// If caller explicitly passed library_ids without all_libraries=true,
				// only keep them when restricted.
				if req.AllLibraries == nil {
					allFalse := false
					upd.AllLibraries = &allFalse
					effectiveAll = false
				}
			}
			if !effectiveAll {
				validated, err := s.validateLibraryIDs(ctx, *req.LibraryIDs)
				if err != nil {
					return UserDetail{}, err
				}
				upd.LibraryIDs = &validated
			}
		}
		if upd.AllLibraries != nil || upd.LibraryIDs != nil {
			auditEvents = append(auditEvents, store.AuditEvent{
				EventType: "admin.user_library_access_updated",
				ActorID:   actor.ID,
				ClientIP:  clientIP,
				Detail:    fmt.Sprintf("updated library permissions for %q", target.Username),
			})
		}
	}

	if req.TOTPRequired != nil && *req.TOTPRequired != target.TOTPRequired {
		upd.TOTPRequired = req.TOTPRequired
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: "admin.totp_policy_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("set totp_required=%t for %q", *req.TOTPRequired, target.Username),
		})
	}

	if req.CanRequest != nil {
		upd.CanRequest = req.CanRequest
	}
	if req.AutoApproveRequests != nil {
		upd.AutoApproveRequests = req.AutoApproveRequests
	}

	effectiveKids := target.IsKids
	if req.IsKids != nil {
		effectiveKids = *req.IsKids
		upd.IsKids = req.IsKids
	}
	if effectiveKids && effectiveRole == "admin" {
		return UserDetail{}, fmt.Errorf("%w: kids profiles cannot have administrator role", ErrValidation)
	}

	effectiveMaxRating := target.MaxContentRating
	if req.MaxContentRating != nil {
		norm, ok := store.NormalizeMaxContentRating(*req.MaxContentRating)
		if !ok {
			return UserDetail{}, fmt.Errorf("%w: max_content_rating must be empty or one of G, PG, PG-13, R, NC-17", ErrValidation)
		}
		effectiveMaxRating = norm
		upd.MaxContentRating = &norm
	}
	if effectiveRole == "admin" {
		if target.MaxContentRating != "" || upd.MaxContentRating != nil {
			empty := ""
			upd.MaxContentRating = &empty
		}
		if target.IsKids || upd.IsKids != nil {
			f := false
			upd.IsKids = &f
		}
	} else if effectiveKids {
		if effectiveMaxRating == "" {
			def := store.DefaultKidsMaxContentRating
			upd.MaxContentRating = &def
		}
		f := false
		upd.CanRequest = &f
		upd.AutoApproveRequests = &f
	}
	if upd.MaxContentRating != nil || upd.IsKids != nil {
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: "admin.parental_controls_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("updated parental controls for %q", target.Username),
		})
	}

	if req.HouseholdVisible != nil {
		upd.HouseholdVisible = req.HouseholdVisible
	}
	if req.RemoteMaxBitrate != nil && *req.RemoteMaxBitrate != target.RemoteMaxBitrate {
		if *req.RemoteMaxBitrate < 0 || *req.RemoteMaxBitrate > MaxRemoteBitrateCap {
			return UserDetail{}, fmt.Errorf("%w: remote_max_bitrate must be between 0 and %d", ErrValidation, MaxRemoteBitrateCap)
		}
		upd.RemoteMaxBitrate = req.RemoteMaxBitrate
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: "admin.remote_quality_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("set remote_max_bitrate=%d for %q", *req.RemoteMaxBitrate, target.Username),
		})
	}
	if req.PIN != nil {
		pin := strings.TrimSpace(*req.PIN)
		if pin == "" {
			empty := ""
			upd.PINHash = &empty
			auditEvents = append(auditEvents, store.AuditEvent{
				EventType: "admin.pin_cleared",
				ActorID:   actor.ID,
				ClientIP:  clientIP,
				Detail:    fmt.Sprintf("cleared profile PIN for %q", target.Username),
			})
		} else {
			pinHash, err := HashPIN(pin)
			if err != nil {
				return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, err)
			}
			upd.PINHash = &pinHash
			auditEvents = append(auditEvents, store.AuditEvent{
				EventType: "admin.pin_set",
				ActorID:   actor.ID,
				ClientIP:  clientIP,
				Detail:    fmt.Sprintf("set profile PIN for %q", target.Username),
			})
		}
	}

	if err := s.store.AdminUpdateUser(ctx, targetID, upd); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return UserDetail{}, ErrNotFound
		}
		return UserDetail{}, err
	}

	// If an owner's content rating cap was tightened, clamp any managed profiles in their household.
	if !target.IsManaged() && upd.MaxContentRating != nil && *upd.MaxContentRating != "" {
		if managed, err := s.store.ListManagedProfilesByOwner(ctx, targetID); err == nil {
			ownerCap := *upd.MaxContentRating
			for _, mp := range managed {
				if !store.IsContentRatingCapWithin(mp.EffectiveMaxContentRating(), ownerCap) {
					clamped := ownerCap
					_ = s.store.AdminUpdateUser(ctx, mp.ID, store.AdminUserUpdate{
						MaxContentRating: &clamped,
					})
				}
			}
		}
	}

	if len(auditEvents) == 0 && (upd.DisplayName != nil || upd.AvatarIcon != nil || upd.CanRequest != nil || upd.AutoApproveRequests != nil || upd.HouseholdVisible != nil) {
		auditEvents = append(auditEvents, store.AuditEvent{
			EventType: "admin.user_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("updated profile for %q", target.Username),
		})
	}
	for _, ev := range auditEvents {
		_ = s.store.InsertAuditEvent(ctx, ev)
	}

	return s.GetUserDetail(ctx, targetID)
}

// CreateHouseholdProfile creates a passwordless managed profile inside owner's household.
func (s *Service) CreateHouseholdProfile(ctx context.Context, owner store.User, req CreateHouseholdProfileRequest, clientIP string) (store.User, error) {
	if owner.IsManaged() || owner.IsKids {
		return store.User{}, fmt.Errorf("%w: only household owners can manage profiles", ErrForbidden)
	}

	count, err := s.store.CountManagedProfiles(ctx, owner.ID)
	if err != nil {
		return store.User{}, err
	}
	if count >= MaxManagedProfilesPerHousehold {
		return store.User{}, fmt.Errorf("%w: maximum of %d managed profiles per household reached", ErrValidation, MaxManagedProfilesPerHousehold)
	}

	displayName := strings.TrimSpace(req.DisplayName)
	if len(displayName) < 1 || len(displayName) > 64 {
		return store.User{}, fmt.Errorf("%w: display_name must be between 1 and 64 characters", ErrValidation)
	}

	avatarIcon := store.DefaultAvatarIcon
	if req.AvatarIcon != nil {
		var err error
		avatarIcon, err = store.NormalizeAvatarIcon(*req.AvatarIcon)
		if err != nil {
			return store.User{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
	}

	ownerMax := owner.EffectiveMaxContentRating()
	maxRating, ok := store.NormalizeMaxContentRating(req.MaxContentRating)
	if !ok {
		return store.User{}, fmt.Errorf("%w: max_content_rating must be empty or one of G, PG, PG-13, R, NC-17", ErrValidation)
	}
	if req.IsKids && maxRating == "" {
		maxRating = store.DefaultKidsMaxContentRating
		if ownerMax != "" {
			maxRating = store.StricterContentRating(maxRating, ownerMax)
		}
	} else if maxRating == "" && ownerMax != "" {
		maxRating = ownerMax
	}
	if !store.IsContentRatingCapWithin(maxRating, ownerMax) {
		return store.User{}, fmt.Errorf("%w: max_content_rating cannot be less restrictive than household owner's cap (%s)", ErrValidation, ownerMax)
	}

	var pinHash string
	if pin := strings.TrimSpace(req.PIN); pin != "" {
		pinHash, err = HashPIN(pin)
		if err != nil {
			return store.User{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
	}

	allLibraries, libIDs, err := s.resolveManagedLibraryAccess(ctx, owner, req.AllLibraries, req.LibraryIDs, req.LibraryIDs != nil)
	if err != nil {
		return store.User{}, err
	}

	id := uuid.NewString()
	username := "profile_" + strings.ReplaceAll(id, "-", "")[:12]

	u := store.User{
		ID:                  id,
		Username:            username,
		DisplayName:         displayName,
		PasswordHash:        "",
		Role:                "member",
		AllLibraries:        allLibraries,
		CanRequest:          false,
		AutoApproveRequests: false,
		AvatarIcon:          avatarIcon,
		MaxContentRating:    maxRating,
		IsKids:              req.IsKids,
		PINHash:             pinHash,
		HouseholdVisible:    true,
		OwnerID:             owner.ID,
	}
	if err := s.store.CreateUserWithLibraries(ctx, u, libIDs); err != nil {
		if errors.Is(err, store.ErrAlreadyExists) {
			return store.User{}, fmt.Errorf("%w: profile username conflict", ErrConflict)
		}
		return store.User{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "household.profile_created",
		ActorID:   owner.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("created managed profile %q (%s)", displayName, u.ID),
	})

	created, err := s.store.GetUserByID(ctx, u.ID)
	if err != nil {
		return store.User{}, err
	}
	return created, nil
}

// UpdateHouseholdProfile updates a managed profile owned by owner.
func (s *Service) UpdateHouseholdProfile(ctx context.Context, owner store.User, profileID string, req UpdateHouseholdProfileRequest, clientIP string) (store.User, error) {
	if owner.IsManaged() || owner.IsKids {
		return store.User{}, fmt.Errorf("%w: only household owners can manage profiles", ErrForbidden)
	}

	target, err := s.store.GetUserByID(ctx, profileID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrNotFound
		}
		return store.User{}, err
	}
	if target.OwnerID != owner.ID {
		return store.User{}, fmt.Errorf("%w: profile does not belong to your household", ErrForbidden)
	}

	var upd store.AdminUserUpdate

	if req.DisplayName != nil {
		dn := strings.TrimSpace(*req.DisplayName)
		if len(dn) < 1 || len(dn) > 64 {
			return store.User{}, fmt.Errorf("%w: display_name must be between 1 and 64 characters", ErrValidation)
		}
		upd.DisplayName = &dn
	}
	if req.AvatarIcon != nil {
		icon, err := store.NormalizeAvatarIcon(*req.AvatarIcon)
		if err != nil {
			return store.User{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
		upd.AvatarIcon = &icon
	}

	effectiveKids := target.IsKids
	if req.IsKids != nil {
		effectiveKids = *req.IsKids
		upd.IsKids = req.IsKids
	}

	ownerMax := owner.EffectiveMaxContentRating()
	effectiveMax := target.MaxContentRating
	if req.MaxContentRating != nil {
		norm, ok := store.NormalizeMaxContentRating(*req.MaxContentRating)
		if !ok {
			return store.User{}, fmt.Errorf("%w: max_content_rating must be empty or one of G, PG, PG-13, R, NC-17", ErrValidation)
		}
		if !store.IsContentRatingCapWithin(norm, ownerMax) {
			return store.User{}, fmt.Errorf("%w: max_content_rating cannot be less restrictive than household owner's cap (%s)", ErrValidation, ownerMax)
		}
		effectiveMax = norm
		upd.MaxContentRating = &norm
	}
	if effectiveKids && effectiveMax == "" {
		def := store.DefaultKidsMaxContentRating
		if ownerMax != "" {
			def = store.StricterContentRating(def, ownerMax)
		}
		upd.MaxContentRating = &def
	}

	if req.PIN != nil {
		pin := strings.TrimSpace(*req.PIN)
		if pin == "" {
			empty := ""
			upd.PINHash = &empty
		} else {
			pinHash, err := HashPIN(pin)
			if err != nil {
				return store.User{}, fmt.Errorf("%w: %v", ErrValidation, err)
			}
			upd.PINHash = &pinHash
		}
	}

	if req.AllLibraries != nil || req.LibraryIDs != nil {
		var rawIDs []string
		if req.LibraryIDs != nil {
			rawIDs = *req.LibraryIDs
		}
		allLibs, libIDs, err := s.resolveManagedLibraryAccess(ctx, owner, req.AllLibraries, rawIDs, req.LibraryIDs != nil)
		if err != nil {
			return store.User{}, err
		}
		upd.AllLibraries = &allLibs
		if !allLibs {
			upd.LibraryIDs = &libIDs
		}
	}

	if err := s.store.AdminUpdateUser(ctx, target.ID, upd); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrNotFound
		}
		return store.User{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "household.profile_updated",
		ActorID:   owner.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated managed profile %s", target.ID),
	})

	updated, err := s.store.GetUserByID(ctx, target.ID)
	if err != nil {
		return store.User{}, err
	}
	return updated, nil
}

// DeleteHouseholdProfile deletes a managed profile owned by owner and revokes its sessions.
func (s *Service) DeleteHouseholdProfile(ctx context.Context, owner store.User, profileID, clientIP string) error {
	if owner.IsManaged() || owner.IsKids {
		return fmt.Errorf("%w: only household owners can manage profiles", ErrForbidden)
	}

	target, err := s.store.GetUserByID(ctx, profileID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if target.OwnerID != owner.ID {
		return fmt.Errorf("%w: profile does not belong to your household", ErrForbidden)
	}

	if err := s.store.DeleteUser(ctx, target.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if target.AvatarPath != "" {
		_ = os.Remove(target.AvatarPath)
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "household.profile_deleted",
		ActorID:   owner.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("deleted managed profile %q (%s)", target.DisplayName, target.ID),
	})
	return nil
}

// resolveManagedLibraryAccess validates library access for a managed profile against its owner's permissions.
func (s *Service) resolveManagedLibraryAccess(ctx context.Context, owner store.User, reqAll *bool, reqLibIDs []string, libIDsProvided bool) (bool, []string, error) {
	if owner.HasUnrestrictedLibraryAccess() {
		allLibs := true
		if reqAll != nil {
			allLibs = *reqAll
		} else if libIDsProvided && len(reqLibIDs) > 0 {
			allLibs = false
		}
		if allLibs {
			return true, nil, nil
		}
		validated, err := s.validateLibraryIDs(ctx, reqLibIDs)
		if err != nil {
			return false, nil, err
		}
		return false, validated, nil
	}

	// Owner is restricted to a specific set of libraries.
	if reqAll != nil && *reqAll {
		return false, nil, fmt.Errorf("%w: managed profile cannot have access to all libraries when owner is restricted", ErrValidation)
	}
	ownerLibs, err := s.store.GetUserLibraryIDs(ctx, owner.ID)
	if err != nil {
		return false, nil, err
	}
	if !libIDsProvided {
		return false, ownerLibs, nil
	}
	validated, err := s.validateLibraryIDs(ctx, reqLibIDs)
	if err != nil {
		return false, nil, err
	}
	ownerSet := make(map[string]bool, len(ownerLibs))
	for _, id := range ownerLibs {
		ownerSet[id] = true
	}
	for _, id := range validated {
		if !ownerSet[id] {
			return false, nil, fmt.Errorf("%w: library_id %q is not permitted for this household", ErrValidation, id)
		}
	}
	return false, validated, nil
}

// UpdateSelfProfile updates the authenticated user's own display name, preset avatar icon, and preferences.
func (s *Service) UpdateSelfProfile(ctx context.Context, actor store.User, displayName, avatarIcon *string, prefs *store.UserPreferences, clientIP string) (UserDetail, error) {
	dn := actor.DisplayName
	if displayName != nil {
		trimmed := strings.TrimSpace(*displayName)
		if len(trimmed) < 1 || len(trimmed) > 64 {
			return UserDetail{}, fmt.Errorf("%w: display_name must be between 1 and 64 characters", ErrValidation)
		}
		dn = trimmed
	}

	icon := actor.AvatarIcon
	if avatarIcon != nil {
		norm, err := store.NormalizeAvatarIcon(*avatarIcon)
		if err != nil {
			return UserDetail{}, fmt.Errorf("%w: %v", ErrValidation, err)
		}
		icon = norm
	}

	curPrefs := actor.Preferences()
	if prefs != nil {
		p := *prefs
		p.AudioLanguage = strings.TrimSpace(p.AudioLanguage)
		p.SubtitleLanguage = strings.TrimSpace(p.SubtitleLanguage)
		if len(p.AudioLanguage) > 16 {
			return UserDetail{}, fmt.Errorf("%w: audio_language must be at most 16 characters", ErrValidation)
		}
		if len(p.SubtitleLanguage) > 16 {
			return UserDetail{}, fmt.Errorf("%w: subtitle_language must be at most 16 characters", ErrValidation)
		}
		if p.MaxBitrate < 0 {
			return UserDetail{}, fmt.Errorf("%w: max_bitrate must be >= 0", ErrValidation)
		}
		for name, mode := range map[string]string{
			"auto_skip_intro":   p.AutoSkipIntro,
			"auto_skip_recap":   p.AutoSkipRecap,
			"auto_skip_credits": p.AutoSkipCredits,
		} {
			if strings.TrimSpace(mode) != "" && store.NormalizeAutoSkip(mode, "") == "" {
				return UserDetail{}, fmt.Errorf("%w: %s must be off, countdown or instant", ErrValidation, name)
			}
		}
		p.NormalizeAutoSkipModes()
		if len(p.PosterBadges) > 0 {
			seen := make(map[string]struct{}, len(p.PosterBadges))
			cleaned := make([]string, 0, len(p.PosterBadges))
			for _, raw := range p.PosterBadges {
				badge := strings.ToLower(strings.TrimSpace(raw))
				switch badge {
				case "resolution", "hdr", "dual_audio", "seasons", "rating":
					if _, dup := seen[badge]; !dup {
						seen[badge] = struct{}{}
						cleaned = append(cleaned, badge)
					}
				default:
					return UserDetail{}, fmt.Errorf("%w: unknown poster badge %q", ErrValidation, raw)
				}
			}
			p.PosterBadges = cleaned
		} else {
			p.PosterBadges = nil
		}
		if p.AnimeAudio == "" {
			p.AnimeAudio = curPrefs.AnimeAudio
		} else if mode, ok := store.NormalizeAnimeAudio(p.AnimeAudio); ok {
			p.AnimeAudio = mode
		} else {
			return UserDetail{}, fmt.Errorf("%w: anime_audio must be subbed or dubbed", ErrValidation)
		}
		if p.SubtitleStyle == nil {
			p.SubtitleStyle = curPrefs.SubtitleStyle
		} else {
			st := *p.SubtitleStyle
			st.Size = strings.ToLower(strings.TrimSpace(st.Size))
			st.Color = strings.ToLower(strings.TrimSpace(st.Color))
			if st.Size == "" {
				st.Size = "medium"
			}
			if st.Color == "" {
				st.Color = "white"
			}
			if !slices.Contains(store.SubtitleSizes, st.Size) {
				return UserDetail{}, fmt.Errorf("%w: unknown subtitle size %q", ErrValidation, st.Size)
			}
			if !slices.Contains(store.SubtitleColors, st.Color) {
				return UserDetail{}, fmt.Errorf("%w: unknown subtitle color %q", ErrValidation, st.Color)
			}
			p.SubtitleStyle = &st
		}
		if p.RatingSources == nil {
			p.RatingSources = curPrefs.RatingSources
		} else {
			seen := make(map[string]struct{}, len(p.RatingSources))
			cleaned := make([]string, 0, len(p.RatingSources))
			for _, raw := range p.RatingSources {
				src := strings.ToLower(strings.TrimSpace(raw))
				if !slices.Contains(store.ValidRatingSources, src) {
					return UserDetail{}, fmt.Errorf("%w: unknown rating source %q", ErrValidation, raw)
				}
				if _, dup := seen[src]; !dup {
					seen[src] = struct{}{}
					cleaned = append(cleaned, src)
				}
			}
			p.RatingSources = cleaned
		}
		if p.NotificationsEnabled == nil {
			p.NotificationsEnabled = curPrefs.NotificationsEnabled
		}
		curPrefs = p
	}

	prefsBytes, err := json.Marshal(curPrefs)
	if err != nil {
		return UserDetail{}, err
	}

	if err := s.store.UpdateUserProfile(ctx, actor.ID, dn, icon, string(prefsBytes)); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return UserDetail{}, ErrNotFound
		}
		return UserDetail{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "user.profile_updated",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated profile for %q", actor.Username),
	})
	return s.GetUserDetail(ctx, actor.ID)
}

// ChangeOwnPassword verifies the user's current password, sets a new Argon2id hash,
// and revokes all other active sessions while keeping currentSessionID valid.
func (s *Service) ChangeOwnPassword(ctx context.Context, actor store.User, currentSessionID, currentPassword, newPassword, clientIP string) error {
	if actor.IsKids || actor.IsManaged() {
		return fmt.Errorf("%w: this profile cannot change its password", ErrForbidden)
	}
	if allowed, retryAfter := s.limiter.Check("chpw:"+clientIP, "chpw:"+actor.ID); !allowed {
		return &RateLimitError{RetryAfter: retryAfter}
	}
	if !VerifyPassword(currentPassword, actor.PasswordHash) {
		s.limiter.RecordFailure("chpw:"+clientIP, "chpw:"+actor.ID)
		return ErrInvalidCredentials
	}
	s.limiter.RecordSuccess("chpw:"+clientIP, "chpw:"+actor.ID)
	hash, err := HashPassword(newPassword)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrValidation, err)
	}
	if err := s.store.UpdateUserPasswordKeepSession(ctx, actor.ID, hash, currentSessionID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "user.password_changed",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    "changed own password and revoked other sessions",
	})
	return nil
}

// RevokeOtherSessions revokes every active session belonging to actor except currentSessionID.
func (s *Service) RevokeOtherSessions(ctx context.Context, actor store.User, currentSessionID, clientIP string) (int64, error) {
	n, err := s.store.RevokeUserSessions(ctx, actor.ID, currentSessionID)
	if err != nil {
		return 0, err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.other_sessions_revoked",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("revoked %d other session(s)", n),
	})
	return n, nil
}

// ListUserSessionsAdmin returns active sessions for targetID (admin-only at API layer).
func (s *Service) ListUserSessionsAdmin(ctx context.Context, targetID string) ([]store.Session, error) {
	if _, err := s.store.GetUserByID(ctx, targetID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return s.store.ListUserSessions(ctx, targetID)
}

// RevokeAllUserSessionsAdmin revokes all active sessions for targetID (admin-only at API layer).
func (s *Service) RevokeAllUserSessionsAdmin(ctx context.Context, actor store.User, targetID, clientIP string) (int64, error) {
	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return 0, ErrNotFound
		}
		return 0, err
	}
	n, err := s.store.RevokeUserSessions(ctx, targetID, "")
	if err != nil {
		return 0, err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.sessions_revoked",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("revoked %d session(s) for %q", n, target.Username),
	})
	return n, nil
}

// saveAvatarFile validates and writes an avatar image (PNG, JPEG, or WebP, max 2 MiB) for target.
func (s *Service) saveAvatarFile(ctx context.Context, target store.User, data []byte) (string, error) {
	if s.dataDir == "" {
		return "", fmt.Errorf("%w: avatar storage is not configured", ErrValidation)
	}
	if len(data) == 0 {
		return "", fmt.Errorf("%w: avatar file is empty", ErrValidation)
	}
	if len(data) > MaxAvatarBytes {
		return "", fmt.Errorf("%w: avatar exceeds maximum size of 2 MiB", ErrPayloadTooLarge)
	}

	mimeType := http.DetectContentType(data)
	var ext string
	switch mimeType {
	case "image/png":
		ext = ".png"
	case "image/jpeg":
		ext = ".jpg"
	case "image/webp":
		ext = ".webp"
	default:
		return "", fmt.Errorf("%w: avatar must be a PNG, JPEG, or WebP image (detected %s)", ErrValidation, mimeType)
	}

	avatarDir := filepath.Join(s.dataDir, "avatars")
	if err := os.MkdirAll(avatarDir, 0o750); err != nil {
		return "", fmt.Errorf("create avatar directory: %w", err)
	}

	destPath := filepath.Join(avatarDir, target.ID+ext)
	tmpFile, err := os.CreateTemp(avatarDir, target.ID+".*.tmp")
	if err != nil {
		return "", fmt.Errorf("create temp avatar: %w", err)
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.Write(data); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		_ = os.Remove(tmpPath)
		return "", err
	}

	// Remove previous avatar file if extension changed.
	if target.AvatarPath != "" && target.AvatarPath != destPath {
		_ = os.Remove(target.AvatarPath)
	}

	if err := s.store.UpdateUserAvatar(ctx, target.ID, destPath); err != nil {
		_ = os.Remove(destPath)
		if errors.Is(err, store.ErrNotFound) {
			return "", ErrNotFound
		}
		return "", err
	}
	return mimeType, nil
}

// UploadAvatar validates and saves an avatar image (PNG, JPEG, or WebP, max 2 MiB) for actor.
func (s *Service) UploadAvatar(ctx context.Context, actor store.User, data []byte, clientIP string) (UserDetail, error) {
	mimeType, err := s.saveAvatarFile(ctx, actor, data)
	if err != nil {
		return UserDetail{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "user.avatar_updated",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated avatar (%s)", mimeType),
	})
	return s.GetUserDetail(ctx, actor.ID)
}

// DeleteAvatar removes actor's avatar file and clears avatar_path.
func (s *Service) DeleteAvatar(ctx context.Context, actor store.User, clientIP string) (UserDetail, error) {
	if actor.AvatarPath != "" {
		_ = os.Remove(actor.AvatarPath)
	}
	if err := s.store.UpdateUserAvatar(ctx, actor.ID, ""); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return UserDetail{}, ErrNotFound
		}
		return UserDetail{}, err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "user.avatar_deleted",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    "removed avatar",
	})
	return s.GetUserDetail(ctx, actor.ID)
}

// UploadHouseholdProfileAvatar validates and saves an avatar image for a managed profile owned by owner.
func (s *Service) UploadHouseholdProfileAvatar(ctx context.Context, owner store.User, profileID string, data []byte, clientIP string) (store.User, error) {
	if owner.IsManaged() || owner.IsKids {
		return store.User{}, fmt.Errorf("%w: only household owners can manage profiles", ErrForbidden)
	}
	target, err := s.store.GetUserByID(ctx, profileID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrNotFound
		}
		return store.User{}, err
	}
	if target.OwnerID != owner.ID {
		return store.User{}, fmt.Errorf("%w: profile does not belong to your household", ErrForbidden)
	}

	mimeType, err := s.saveAvatarFile(ctx, target, data)
	if err != nil {
		return store.User{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "household.profile_avatar_updated",
		ActorID:   owner.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated avatar for managed profile %s (%s)", target.ID, mimeType),
	})
	updated, err := s.store.GetUserByID(ctx, target.ID)
	if err != nil {
		return store.User{}, err
	}
	return updated, nil
}

// DeleteHouseholdProfileAvatar removes a managed profile's avatar file and clears avatar_path.
func (s *Service) DeleteHouseholdProfileAvatar(ctx context.Context, owner store.User, profileID, clientIP string) (store.User, error) {
	if owner.IsManaged() || owner.IsKids {
		return store.User{}, fmt.Errorf("%w: only household owners can manage profiles", ErrForbidden)
	}
	target, err := s.store.GetUserByID(ctx, profileID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrNotFound
		}
		return store.User{}, err
	}
	if target.OwnerID != owner.ID {
		return store.User{}, fmt.Errorf("%w: profile does not belong to your household", ErrForbidden)
	}

	if target.AvatarPath != "" {
		_ = os.Remove(target.AvatarPath)
	}
	if err := s.store.UpdateUserAvatar(ctx, target.ID, ""); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrNotFound
		}
		return store.User{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "household.profile_avatar_deleted",
		ActorID:   owner.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("removed avatar for managed profile %s", target.ID),
	})
	updated, err := s.store.GetUserByID(ctx, target.ID)
	if err != nil {
		return store.User{}, err
	}
	return updated, nil
}

// GetAvatarPath resolves and verifies the on-disk avatar path for userID,
// enforcing that actor is an admin, the target user themselves, or in the same household.
func (s *Service) GetAvatarPath(ctx context.Context, actor store.User, userID string) (string, error) {
	u, err := s.store.GetUserByID(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return "", ErrNotFound
		}
		return "", err
	}
	if actor.Role != "admin" && actor.ID != u.ID && actor.HouseholdOwnerID() != u.HouseholdOwnerID() {
		return "", ErrForbidden
	}
	if u.AvatarPath == "" {
		return "", ErrNotFound
	}
	if s.dataDir != "" {
		avatarRoot, err1 := filepath.Abs(filepath.Join(s.dataDir, "avatars"))
		avatarAbs, err2 := filepath.Abs(u.AvatarPath)
		if err1 != nil || err2 != nil || !strings.HasPrefix(avatarAbs, avatarRoot+string(filepath.Separator)) {
			return "", ErrNotFound
		}
	}
	if _, err := os.Stat(u.AvatarPath); err != nil {
		return "", ErrNotFound
	}
	return u.AvatarPath, nil
}

// CanAccessLibrary reports whether user is permitted to access libraryID.
func (s *Service) CanAccessLibrary(ctx context.Context, user store.User, libraryID string) (bool, error) {
	return s.store.CanUserAccessLibrary(ctx, user, libraryID)
}

// LibraryScope returns (allowedIDs, unrestricted, err) for scoping catalog queries to user.
func (s *Service) LibraryScope(ctx context.Context, user store.User) ([]string, bool, error) {
	return s.store.AccessibleLibraryIDs(ctx, user)
}

// CreateInvite creates a time-limited, optionally multi-use invitation token (admin-only).
func (s *Service) CreateInvite(ctx context.Context, actor store.User, req CreateInviteRequest, clientIP string) (CreatedInvite, error) {
	role := strings.TrimSpace(req.Role)
	if role == "" {
		role = "member"
	}
	if role != "admin" && role != "member" {
		return CreatedInvite{}, fmt.Errorf("%w: role must be 'admin' or 'member'", ErrValidation)
	}

	maxUses := req.MaxUses
	if maxUses == 0 {
		maxUses = 1
	}
	if maxUses < 1 || maxUses > 100 {
		return CreatedInvite{}, fmt.Errorf("%w: max_uses must be between 1 and 100", ErrValidation)
	}

	expiresInHours := req.ExpiresInHours
	if expiresInHours == 0 {
		expiresInHours = 72
	}
	if expiresInHours < 1 || expiresInHours > 720 {
		return CreatedInvite{}, fmt.Errorf("%w: expires_in_hours must be between 1 and 720", ErrValidation)
	}

	label := strings.TrimSpace(req.Label)
	if len(label) > 120 {
		return CreatedInvite{}, fmt.Errorf("%w: label must be at most 120 characters", ErrValidation)
	}

	allLibraries := true
	if req.AllLibraries != nil {
		allLibraries = *req.AllLibraries
	}
	if role == "admin" {
		allLibraries = true
	}

	var libIDs []string
	var err error
	if !allLibraries {
		libIDs, err = s.validateLibraryIDs(ctx, req.LibraryIDs)
		if err != nil {
			return CreatedInvite{}, err
		}
	}

	rawToken, err := randomToken(32)
	if err != nil {
		return CreatedInvite{}, err
	}
	prefix := rawToken
	if len(prefix) > 8 {
		prefix = prefix[:8]
	}

	now := s.now().UTC()
	inv := store.UserInvite{
		ID:           uuid.NewString(),
		TokenHash:    hashOpaqueToken(rawToken),
		TokenPrefix:  prefix,
		Label:        label,
		Role:         role,
		AllLibraries: allLibraries,
		RequireTOTP:  req.RequireTOTP,
		LibraryIDs:   libIDs,
		MaxUses:      maxUses,
		CreatedBy:    actor.ID,
		ExpiresAt:    now.Add(time.Duration(expiresInHours) * time.Hour),
	}
	if err := s.store.CreateUserInvite(ctx, inv); err != nil {
		return CreatedInvite{}, err
	}
	stored, err := s.store.GetUserInviteByID(ctx, inv.ID)
	if err != nil {
		return CreatedInvite{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.invite_created",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("created %s invite %s (max_uses=%d)", role, stored.ID, maxUses),
	})
	return CreatedInvite{Invite: stored, Token: rawToken}, nil
}

// ListInvites returns all invites ordered newest first (admin-only).
func (s *Service) ListInvites(ctx context.Context) ([]store.UserInvite, error) {
	return s.store.ListUserInvites(ctx)
}

// RevokeInvite revokes an invite by ID (admin-only).
func (s *Service) RevokeInvite(ctx context.Context, actor store.User, inviteID, clientIP string) error {
	if err := s.store.RevokeUserInvite(ctx, inviteID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.invite_revoked",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("revoked invite %s", inviteID),
	})
	return nil
}

// ClearInactiveInvites deletes revoked, expired, and exhausted invites (admin-only).
func (s *Service) ClearInactiveInvites(ctx context.Context, actor store.User, clientIP string) (int64, error) {
	n, err := s.store.DeleteInactiveUserInvites(ctx, s.now())
	if err != nil {
		return 0, err
	}
	if n > 0 {
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.invites_cleared",
			ActorID:   actor.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("cleared %d inactive invite(s)", n),
		})
	}
	return n, nil
}

// InspectInvite validates an invite token for onboarding UI display.
func (s *Service) InspectInvite(ctx context.Context, rawToken, clientIP string) (store.UserInvite, error) {
	if allowed, retryAfter := s.limiter.Check("invite:"+clientIP, ""); !allowed {
		return store.UserInvite{}, &RateLimitError{RetryAfter: retryAfter}
	}
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return store.UserInvite{}, ErrNotFound
	}
	inv, err := s.store.GetUserInviteByTokenHash(ctx, hashOpaqueToken(rawToken))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("invite:"+clientIP, "")
			return store.UserInvite{}, ErrNotFound
		}
		return store.UserInvite{}, err
	}
	now := s.now().UTC()
	if inv.RevokedAt != nil {
		return store.UserInvite{}, ErrInviteRevoked
	}
	if !inv.ExpiresAt.After(now) {
		return store.UserInvite{}, ErrInviteExpired
	}
	if inv.UseCount >= inv.MaxUses {
		return store.UserInvite{}, ErrInviteExhausted
	}
	return inv, nil
}

// AcceptInvite claims a valid invite token, creates the user account, and issues a session.
func (s *Service) AcceptInvite(ctx context.Context, rawToken, username, displayName, password, clientKind, clientName, clientIP, userAgent string) (AuthResult, error) {
	if allowed, retryAfter := s.limiter.Check("invite:"+clientIP, ""); !allowed {
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}

	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		s.limiter.RecordFailure("invite:"+clientIP, "")
		return AuthResult{}, ErrNotFound
	}
	tokenHash := hashOpaqueToken(rawToken)
	inviteKey := "invite:" + tokenHash[:12]
	if allowed, retryAfter := s.limiter.Check("invite:"+clientIP, inviteKey); !allowed {
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}

	// Validate the invite BEFORE running Argon2id hashing to prevent CPU DoS.
	invPre, err := s.store.GetUserInviteByTokenHash(ctx, tokenHash)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, ErrNotFound
		}
		return AuthResult{}, err
	}
	now := s.now().UTC()
	if invPre.RevokedAt != nil {
		s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
		return AuthResult{}, ErrInviteRevoked
	}
	if !invPre.ExpiresAt.After(now) {
		s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
		return AuthResult{}, ErrInviteExpired
	}
	if invPre.UseCount >= invPre.MaxUses {
		s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
		return AuthResult{}, ErrInviteExhausted
	}

	username, err = validateUsername(username)
	if err != nil {
		return AuthResult{}, err
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = username
	}
	if len(displayName) > 64 {
		return AuthResult{}, fmt.Errorf("%w: display_name must be at most 64 characters", ErrValidation)
	}
	if clientKind == "" {
		clientKind = "web"
	}
	if clientKind != "web" && clientKind != "app" {
		return AuthResult{}, fmt.Errorf("%w: client_kind must be 'web' or 'app'", ErrValidation)
	}
	if clientName == "" {
		if clientKind == "web" {
			clientName = "Lune Web"
		} else {
			clientName = "Lune App"
		}
	}

	hash, err := HashPassword(password)
	if err != nil {
		if errors.Is(err, ErrServerBusy) {
			return AuthResult{}, err
		}
		return AuthResult{}, fmt.Errorf("%w: %v", ErrValidation, err)
	}

	user := store.User{
		ID:           uuid.NewString(),
		Username:     username,
		DisplayName:  displayName,
		PasswordHash: hash,
	}
	created, inv, err := s.store.AcceptUserInvite(ctx, tokenHash, user, s.now().UTC())
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, ErrNotFound
		case errors.Is(err, store.ErrInviteRevoked):
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, ErrInviteRevoked
		case errors.Is(err, store.ErrInviteExpired):
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, ErrInviteExpired
		case errors.Is(err, store.ErrInviteExhausted):
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, ErrInviteExhausted
		case errors.Is(err, store.ErrAlreadyExists):
			s.limiter.RecordFailure("invite:"+clientIP, inviteKey)
			return AuthResult{}, fmt.Errorf("%w: username already exists", ErrConflict)
		default:
			return AuthResult{}, err
		}
	}

	s.limiter.RecordSuccess("invite:"+clientIP, inviteKey)
	res, err := s.issueSession(ctx, created, clientKind, clientName, clientIP, userAgent)
	if err != nil {
		return AuthResult{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.invite_accepted",
		ActorID:   created.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("user %q registered via invite %s", created.Username, inv.ID),
	})
	return res, nil
}

// AddUserMark adds a media item to the user's watchlist or favorites after checking library access.
func (s *Service) AddUserMark(ctx context.Context, user store.User, itemID, kind string) error {
	item, err := s.store.GetMediaItem(ctx, itemID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	allowed, err := s.store.CanUserAccessLibrary(ctx, user, item.LibraryID)
	if err != nil {
		return err
	}
	if !allowed {
		return ErrForbidden
	}
	if ok, err := s.store.CanUserAccessItemRating(ctx, user, item); err != nil || !ok {
		return ErrForbidden
	}
	return s.store.AddUserMediaMark(ctx, user.ID, itemID, kind)
}

// RemoveUserMark removes a media item from the user's watchlist or favorites.
func (s *Service) RemoveUserMark(ctx context.Context, user store.User, itemID, kind string) error {
	return s.store.RemoveUserMediaMark(ctx, user.ID, itemID, kind)
}

// GetItemMarks returns whether itemID is in the user's watchlist and/or favorites.
func (s *Service) GetItemMarks(ctx context.Context, userID, itemID string) (inWatchlist bool, isFavorite bool, err error) {
	return s.store.GetUserMediaMarksForItem(ctx, userID, itemID)
}

// GetDismissedAlerts returns the persisted list of cleared console alert IDs.
func (s *Service) GetDismissedAlerts(ctx context.Context) ([]string, error) {
	raw, err := s.store.GetSetting(ctx, dismissedAlertsKey)
	if errors.Is(err, store.ErrNotFound) || raw == "" {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	var ids []string
	if err := json.Unmarshal([]byte(raw), &ids); err != nil {
		return []string{}, nil
	}
	if ids == nil {
		return []string{}, nil
	}
	return ids, nil
}

// DismissAlerts appends alert IDs to the persisted dismissed set (admin-only at API layer).
func (s *Service) DismissAlerts(ctx context.Context, newIDs []string) ([]string, error) {
	existing, err := s.GetDismissedAlerts(ctx)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(existing)+len(newIDs))
	merged := make([]string, 0, len(existing)+len(newIDs))
	for _, id := range existing {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		merged = append(merged, id)
	}
	for _, id := range newIDs {
		id = strings.TrimSpace(id)
		if id == "" || len(id) > 160 || seen[id] {
			continue
		}
		seen[id] = true
		merged = append(merged, id)
	}
	if len(merged) > maxStoredDismissedAlerts {
		merged = merged[len(merged)-maxStoredDismissedAlerts:]
	}
	b, err := json.Marshal(merged)
	if err != nil {
		return nil, err
	}
	if err := s.store.SetSetting(ctx, dismissedAlertsKey, string(b)); err != nil {
		return nil, err
	}
	return merged, nil
}

// ListUserMarks returns the user's watchlist or favorite items scoped to accessible libraries
// and the user's content-rating cap.
func (s *Service) ListUserMarks(ctx context.Context, user store.User, kind string, limit, offset int) ([]store.MediaItem, int, error) {
	allowedIDs, unrestricted, err := s.store.AccessibleLibraryIDs(ctx, user)
	if err != nil {
		return nil, 0, err
	}
	return s.store.ListUserMediaMarks(ctx, user.ID, kind, allowedIDs, !unrestricted, limit, offset, user.EffectiveMaxContentRating())
}

func (s *Service) validateLibraryIDs(ctx context.Context, raw []string) ([]string, error) {
	seen := make(map[string]bool, len(raw))
	clean := make([]string, 0, len(raw))
	for _, id := range raw {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		clean = append(clean, id)
	}
	if len(clean) == 0 {
		return clean, nil
	}
	existing, err := s.store.ExistingLibraryIDs(ctx, clean)
	if err != nil {
		return nil, err
	}
	for _, id := range clean {
		if !existing[id] {
			return nil, fmt.Errorf("%w: unknown library_id %q", ErrValidation, id)
		}
	}
	return clean, nil
}

func validateUsername(raw string) (string, error) {
	u := strings.TrimSpace(raw)
	if len(u) < 2 || len(u) > 64 {
		return "", fmt.Errorf("%w: username must be between 2 and 64 characters", ErrValidation)
	}
	for _, r := range u {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "", fmt.Errorf("%w: username must not contain spaces or control characters", ErrValidation)
		}
	}
	return u, nil
}

// CanAccessItemRating reports whether user's content-rating cap permits item, judged by its
// effective rating (an episode uses its series' locked content rating when one is set).
func (s *Service) CanAccessItemRating(ctx context.Context, user store.User, item store.MediaItem) (bool, error) {
	return s.store.CanUserAccessItemRating(ctx, user, item)
}
