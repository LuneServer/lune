package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

const (
	webSessionTTL         = 14 * 24 * time.Hour
	webSessionRenewWindow = webSessionTTL / 2 // 7 days: slide active web sessions once past halfway
	appAccessTokenTTL     = 1 * time.Hour
	appRefreshTokenTTL    = 90 * 24 * time.Hour
	deviceCodeTTL         = 10 * time.Minute
	devicePollInterval    = 5 // seconds
)

var (
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrTOTPRequired       = errors.New("two-factor authentication code required")
	ErrInvalidTOTPCode    = errors.New("invalid two-factor authentication code")
	ErrPINRequired        = errors.New("profile PIN required")
	ErrInvalidPIN         = errors.New("invalid profile PIN")
	// ErrOwnerPINRequired / ErrOwnerPasswordRequired: a managed profile is switching to a less
	// restricted profile that has no PIN of its own, so the household owner must approve it.
	ErrOwnerPINRequired      = errors.New("household owner PIN required")
	ErrOwnerPasswordRequired = errors.New("household owner password required")
	ErrInvalidOwnerPassword  = errors.New("invalid household owner password")
	// ErrCurrentPINRequired: changing or clearing an existing PIN needs the current PIN or password.
	ErrCurrentPINRequired = errors.New("current PIN or password required")
	// ErrInvalidCurrentPassword: the current password sent to change a PIN is wrong.
	ErrInvalidCurrentPassword = errors.New("invalid current password")
	ErrAccountDisabled        = errors.New("account is disabled")
	ErrSetupCompleted         = errors.New("initial setup already completed")
	ErrUnauthorized           = errors.New("unauthorized")
	// ErrSessionExpired wraps ErrUnauthorized when a presented token matches a real session
	// row that has expired or been revoked (as opposed to an unknown or forged token).
	ErrSessionExpired  = fmt.Errorf("%w: session expired or revoked", ErrUnauthorized)
	ErrForbidden       = errors.New("forbidden")
	ErrNotFound        = errors.New("not found")
	ErrConflict        = errors.New("conflict")
	ErrDevicePending   = errors.New("authorization pending")
	ErrDeviceExpired   = errors.New("device code expired")
	ErrDeviceDenied    = errors.New("device authorization denied")
	ErrInviteExpired   = errors.New("invite expired")
	ErrInviteRevoked   = errors.New("invite revoked")
	ErrInviteExhausted = errors.New("invite has reached its maximum uses")
	ErrPayloadTooLarge = errors.New("payload too large")
	ErrValidation      = errors.New("validation error")
	// ErrSetupTokenRequired / ErrInvalidSetupToken: first-run setup from a remote address must
	// present the one-time setup code printed in the server log.
	ErrSetupTokenRequired = errors.New("setup code required")
	ErrInvalidSetupToken  = errors.New("invalid setup code")

	// ErrPairTicketInvalid means the one-code sign-in code is unknown, expired, or already used.
	ErrPairTicketInvalid = errors.New("pairing code is invalid, expired, or already used")
	// ErrPairTicketWrongDevice means the code was paired by a different device than the caller.
	ErrPairTicketWrongDevice = errors.New("pairing code belongs to a different device")
)

// RateLimitError signals that the client is temporarily locked out.
type RateLimitError struct {
	RetryAfter time.Duration
}

func (e *RateLimitError) Error() string {
	return fmt.Sprintf("too many failed attempts; retry in %s", e.RetryAfter.Round(time.Second))
}

// Service implements Lune's identity, session, device-login, and audit logic.
type Service struct {
	store          *store.Store
	limiter        *security.AuthRateLimiter
	pinLimiter     *security.AuthRateLimiter
	dataDir        string
	now            func() time.Time
	onLockoutMu    sync.RWMutex
	onLockout      func(ip, reason string)
	devicePollMu   sync.Mutex
	deviceLastPoll map[string]time.Time

	// totpLastStep remembers the newest TOTP time step each user has signed in with, so an
	// intercepted code cannot be replayed inside its validity window.
	totpMu       sync.Mutex
	totpLastStep map[string]int64

	setupMu        sync.RWMutex
	setupTokenHash string

	pairMu      sync.Mutex
	pairTickets map[string]pairTicket
	pairLoaded  bool
	// pairCodeKey keys pairing-code hashes (HMAC-SHA256). It is the shared Airlock secret,
	// so ticket keys match the hashes Airlock records on admitted devices. Without it,
	// pair tickets are disabled.
	pairCodeKey []byte
}

// pairTicket is persisted (as JSON in server_settings) so a TV waiting up to 24h for admin
// approval can still finish its one-code sign-in after a Lune restart. Keys are code hashes.
type pairTicket struct {
	UserID           string    `json:"user_id"`
	DeviceID         string    `json:"device_id,omitempty"`
	ClientName       string    `json:"client_name,omitempty"`
	IssuedByID       string    `json:"issued_by_id,omitempty"`
	IssuedByUsername string    `json:"issued_by_username,omitempty"`
	CreatedAt        time.Time `json:"created_at"`
	ExpiresAt        time.Time `json:"expires_at"`
}

const (
	pairTicketsSettingKey  = "airlock_pair_tickets"
	maxPairTicketsPerUser  = 5
	pairTicketPersistLimit = 3 * time.Second
)

// PairTicketMeta reports who issued a redeemed one-code pairing ticket.
type PairTicketMeta struct {
	IssuedByID       string
	IssuedByUsername string
}

// NewService constructs an auth Service.
func NewService(s *store.Store, limiter *security.AuthRateLimiter) *Service {
	if limiter == nil {
		limiter = security.NewAuthRateLimiter()
	}
	return &Service{
		store:          s,
		limiter:        limiter,
		pinLimiter:     security.NewPINRateLimiter(),
		now:            time.Now,
		deviceLastPoll: make(map[string]time.Time),
		totpLastStep:   make(map[string]int64),
		pairTickets:    make(map[string]pairTicket),
	}
}

// SetSetupToken sets the one-time code that first-run setup from a remote address must present.
func (s *Service) SetSetupToken(token string) {
	s.setupMu.Lock()
	defer s.setupMu.Unlock()
	if strings.TrimSpace(token) == "" {
		s.setupTokenHash = ""
		return
	}
	s.setupTokenHash = hashOpaqueToken(normalizeSetupToken(token))
}

func (s *Service) setupTokenMatches(provided string) bool {
	s.setupMu.RLock()
	want := s.setupTokenHash
	s.setupMu.RUnlock()
	if want == "" || strings.TrimSpace(provided) == "" {
		return false
	}
	got := hashOpaqueToken(normalizeSetupToken(provided))
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// GenerateSetupToken returns a random one-time setup code formatted like XXXX-XXXX-XXXX.
func GenerateSetupToken() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	chars := make([]byte, len(b))
	for i := range b {
		chars[i] = userCodeAlphabet[int(b[i])%len(userCodeAlphabet)]
	}
	return string(chars[:4]) + "-" + string(chars[4:8]) + "-" + string(chars[8:]), nil
}

func normalizeSetupToken(raw string) string {
	clean := strings.ToUpper(strings.TrimSpace(raw))
	clean = strings.ReplaceAll(clean, "-", "")
	return strings.ReplaceAll(clean, " ", "")
}

// SetDataDir configures the base data directory used for user assets such as avatars.
func (s *Service) SetDataDir(dir string) {
	s.dataDir = strings.TrimSpace(dir)
}

// SetOnLockout registers a callback invoked whenever an IP triggers an auth lockout.
func (s *Service) SetOnLockout(fn func(ip, reason string)) {
	s.onLockoutMu.Lock()
	s.onLockout = fn
	s.onLockoutMu.Unlock()
}

// TOTPSetupResult holds newly generated TOTP enrollment material for a user.
type TOTPSetupResult struct {
	Secret     string
	OTPAuthURL string
	Issuer     string
	Account    string
	// ReplacesPrevious is true when an earlier unconfirmed secret has just stopped working. The old
	// one is never handed out again: anyone holding a copy of the session could read it.
	ReplacesPrevious bool
}

type AuthResult struct {
	User         store.User
	Session      store.Session
	AccessToken  string
	RefreshToken string
}

type DeviceStartResult struct {
	DeviceCode string
	UserCode   string
	ExpiresIn  int
	Interval   int
}

// SetupAdmin creates the first administrator account and opens an initial web session.
func (s *Service) SetupAdmin(ctx context.Context, username, displayName, password, clientIP, userAgent string) (AuthResult, error) {
	return s.SetupAdminWithToken(ctx, username, displayName, password, "", false, clientIP, userAgent)
}

// SetupAdminWithToken is SetupAdmin that, when requireToken is set, first checks setupToken
// against the one-time setup code.
func (s *Service) SetupAdminWithToken(ctx context.Context, username, displayName, password, setupToken string, requireToken bool, clientIP, userAgent string) (AuthResult, error) {
	if allowed, retryAfter := s.limiter.Check("setup:"+clientIP, ""); !allowed {
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}

	hasUsers, err := s.store.HasUsers(ctx)
	if err != nil {
		return AuthResult{}, err
	}
	if hasUsers {
		s.limiter.RecordFailure("setup:"+clientIP, "")
		return AuthResult{}, ErrSetupCompleted
	}
	if requireToken {
		if strings.TrimSpace(setupToken) == "" {
			return AuthResult{}, ErrSetupTokenRequired
		}
		if !s.setupTokenMatches(setupToken) {
			s.limiter.RecordFailure("setup:"+clientIP, "")
			_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "setup.invalid_code",
				ClientIP:  clientIP,
				Detail:    "first-run setup rejected: wrong setup code",
			})
			return AuthResult{}, ErrInvalidSetupToken
		}
	}

	username = strings.TrimSpace(username)
	displayName = strings.TrimSpace(displayName)
	if len(username) < 2 || len(username) > 64 {
		return AuthResult{}, fmt.Errorf("%w: username must be between 2 and 64 characters", ErrValidation)
	}
	if displayName == "" {
		displayName = username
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
		Role:         "admin",
		AllLibraries: true,
	}
	if err := s.store.CreateInitialAdmin(ctx, user); err != nil {
		if errors.Is(err, store.ErrSetupAlreadyComplete) {
			s.limiter.RecordFailure("setup:"+clientIP, "")
			return AuthResult{}, ErrSetupCompleted
		}
		return AuthResult{}, err
	}
	// The setup code is single-use: once an administrator exists it can never be used again.
	s.SetSetupToken("")

	_ = s.store.TouchUserLastLogin(ctx, user.ID)
	if refreshed, err := s.store.GetUserByID(ctx, user.ID); err == nil {
		user = refreshed
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "setup.completed",
		ActorID:   user.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("initial admin %q created", user.Username),
	})

	return s.issueSession(ctx, user, "web", "Lune Web", clientIP, userAgent)
}

// Login authenticates a user with password, enforces adaptive rate limiting, and issues tokens.
func (s *Service) Login(ctx context.Context, username, password, clientKind, clientName, clientIP, userAgent string) (AuthResult, error) {
	return s.LoginWithTOTP(ctx, username, password, "", clientKind, clientName, clientIP, userAgent)
}

// LoginWithTOTP authenticates a user with password and optional TOTP/recovery code.
func (s *Service) LoginWithTOTP(ctx context.Context, username, password, totpCode, clientKind, clientName, clientIP, userAgent string) (AuthResult, error) {
	username = strings.TrimSpace(username)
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

	allowed, retryAfter, onlyGlobal := s.limiter.CheckDetailed(clientIP, strings.ToLower(username))
	if !allowed && onlyGlobal {
		// The account is locked by failures from elsewhere, but this IP is not. Let it through
		// if the account has signed in from here before, so attackers spraying the account from
		// many addresses cannot keep its real owner locked out.
		if known, err := s.store.UserHasSignedInFromIP(ctx, username, clientIP); err == nil && known {
			allowed = true
		}
	}
	if !allowed {
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "auth.rate_limited",
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("blocked login attempt for %q", username),
		})
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}

	user, err := s.store.GetUserByUsername(ctx, username)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			// Equalize Argon2id timing against invalid usernames.
			if _, busy := VerifyPasswordPublic(password, dummyHash); busy != nil {
				return AuthResult{}, busy
			}
			s.recordLoginFailure(ctx, clientIP, username, "unknown username")
			return AuthResult{}, ErrInvalidCredentials
		}
		return AuthResult{}, err
	}

	if user.IsManaged() || user.PasswordHash == "" {
		// Equalize Argon2id timing against passwordless managed profiles.
		if _, busy := VerifyPasswordPublic(password, dummyHash); busy != nil {
			return AuthResult{}, busy
		}
		s.recordLoginFailure(ctx, clientIP, username, "managed profile login rejected")
		return AuthResult{}, ErrInvalidCredentials
	}

	ok, err := VerifyPasswordPublic(password, user.PasswordHash)
	if err != nil {
		return AuthResult{}, err
	}
	if !ok {
		s.recordLoginFailure(ctx, clientIP, username, "bad password")
		return AuthResult{}, ErrInvalidCredentials
	}
	if user.Disabled {
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "auth.disabled",
			ActorID:   user.ID,
			ClientIP:  clientIP,
			Detail:    "disabled account login rejected",
		})
		return AuthResult{}, ErrAccountDisabled
	}

	if user.TOTPEnabled {
		code := strings.TrimSpace(totpCode)
		if code == "" {
			return AuthResult{}, ErrTOTPRequired
		}
		ok, err := s.verifyUserTOTPOrRecovery(ctx, user, code, clientIP)
		if err != nil {
			return AuthResult{}, err
		}
		if !ok {
			s.recordLoginFailure(ctx, clientIP, username, "bad totp code")
			return AuthResult{}, ErrInvalidTOTPCode
		}
	}

	s.limiter.RecordSuccess(clientIP, strings.ToLower(username))
	_ = s.store.TouchUserLastLogin(ctx, user.ID)
	if refreshed, err := s.store.GetUserByID(ctx, user.ID); err == nil {
		user = refreshed
	}
	res, err := s.issueSession(ctx, user, clientKind, clientName, clientIP, userAgent)
	if err != nil {
		return AuthResult{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.login",
		ActorID:   user.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("%s session (%s)", clientKind, clientName),
	})
	return res, nil
}

// verifyUserTOTPOrRecovery reports whether code is a valid TOTP code or unused recovery
// code for user. A non-nil error (ErrServerBusy) means the check could not run.
func (s *Service) verifyUserTOTPOrRecovery(ctx context.Context, user store.User, code, clientIP string) (bool, error) {
	if step, ok := VerifyTOTPCodeStep(user.TOTPSecret, code, s.now()); ok {
		if s.claimTOTPStep(user.ID, step) {
			return true, nil
		}
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "auth.totp_replay",
			ActorID:   user.ID,
			ClientIP:  clientIP,
			Detail:    "rejected an already-used two-factor code",
		})
		return false, nil
	}
	if strings.TrimSpace(user.TOTPRecoveryHashes) == "" {
		return false, nil
	}
	var hashes []string
	if err := json.Unmarshal([]byte(user.TOTPRecoveryHashes), &hashes); err != nil || len(hashes) == 0 {
		return false, nil
	}
	matched, remaining, err := consumeRecoveryCode(code, hashes)
	if err != nil {
		return false, err
	}
	if !matched {
		return false, nil
	}
	raw, _ := json.Marshal(remaining)
	// Compare-and-swap so two concurrent requests cannot both spend the same recovery code.
	consumed, err := s.store.ConsumeUserTOTPRecoveryHashes(ctx, user.ID, user.TOTPRecoveryHashes, string(raw))
	if err != nil || !consumed {
		return false, nil
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.totp_recovery_used",
		ActorID:   user.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("recovery code consumed (%d remaining)", len(remaining)),
	})
	return true, nil
}

// claimTOTPStep records step as used for userID, refusing it if that step (or a newer one) was
// already used.
func (s *Service) claimTOTPStep(userID string, step int64) bool {
	s.totpMu.Lock()
	defer s.totpMu.Unlock()
	if last, ok := s.totpLastStep[userID]; ok && step <= last {
		return false
	}
	s.totpLastStep[userID] = step
	return true
}

// BeginTOTPSetup generates a pending TOTP secret for the authenticated user.
func (s *Service) BeginTOTPSetup(ctx context.Context, user store.User) (TOTPSetupResult, error) {
	if user.IsKids || user.IsManaged() {
		return TOTPSetupResult{}, fmt.Errorf("%w: this profile cannot manage two-factor authentication", ErrForbidden)
	}
	if user.TOTPEnabled {
		return TOTPSetupResult{}, fmt.Errorf("%w: two-factor authentication is already enabled", ErrConflict)
	}
	secret, err := GenerateTOTPSecret()
	if err != nil {
		return TOTPSetupResult{}, err
	}
	if err := s.store.SetUserTOTPPending(ctx, user.ID, secret); err != nil {
		return TOTPSetupResult{}, err
	}
	return TOTPSetupResult{
		Secret:     secret,
		OTPAuthURL: BuildTOTPURI(user.Username, secret),
		Issuer:     totpIssuer,
		Account:    user.Username,

		ReplacesPrevious: user.TOTPSecret != "",
	}, nil
}

// EnableTOTP verifies password + 6-digit code against the pending secret, enables TOTP,
// and returns 8 one-time recovery codes.
func (s *Service) EnableTOTP(ctx context.Context, user store.User, password, code, clientIP string) ([]string, error) {
	if user.IsKids || user.IsManaged() {
		return nil, fmt.Errorf("%w: this profile cannot manage two-factor authentication", ErrForbidden)
	}
	fresh, err := s.store.GetUserByID(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	if fresh.TOTPEnabled {
		return nil, fmt.Errorf("%w: two-factor authentication is already enabled", ErrConflict)
	}
	if fresh.TOTPSecret == "" {
		return nil, fmt.Errorf("%w: start two-factor setup first", ErrValidation)
	}
	if !VerifyPassword(password, fresh.PasswordHash) {
		return nil, ErrInvalidCredentials
	}
	if !VerifyTOTPCode(fresh.TOTPSecret, code, s.now()) {
		return nil, ErrInvalidTOTPCode
	}
	plain, hashes, err := GenerateRecoveryCodes()
	if err != nil {
		return nil, err
	}
	rawHashes, err := json.Marshal(hashes)
	if err != nil {
		return nil, err
	}
	if err := s.store.EnableUserTOTP(ctx, fresh.ID, string(rawHashes)); err != nil {
		return nil, err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.totp_enabled",
		ActorID:   fresh.ID,
		ClientIP:  clientIP,
		Detail:    "two-factor authentication enabled",
	})
	return plain, nil
}

// DisableTOTP disables TOTP for the authenticated user after verifying password and current code.
func (s *Service) DisableTOTP(ctx context.Context, user store.User, password, code, clientIP string) error {
	if user.IsKids || user.IsManaged() {
		return fmt.Errorf("%w: this profile cannot manage two-factor authentication", ErrForbidden)
	}
	fresh, err := s.store.GetUserByID(ctx, user.ID)
	if err != nil {
		return err
	}
	if !fresh.TOTPEnabled {
		return nil
	}
	if fresh.TOTPRequired {
		return fmt.Errorf("%w: two-factor authentication is required for your account by an administrator", ErrForbidden)
	}
	if !VerifyPassword(password, fresh.PasswordHash) {
		return ErrInvalidCredentials
	}
	if ok, err := s.verifyUserTOTPOrRecovery(ctx, fresh, code, clientIP); err != nil {
		return err
	} else if !ok {
		return ErrInvalidTOTPCode
	}
	if err := s.store.DisableUserTOTP(ctx, fresh.ID); err != nil {
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.totp_disabled",
		ActorID:   fresh.ID,
		ClientIP:  clientIP,
		Detail:    "two-factor authentication disabled",
	})
	return nil
}

// AdminResetTOTP allows an administrator to disable TOTP for a locked-out user.
func (s *Service) AdminResetTOTP(ctx context.Context, actor store.User, targetUserID, clientIP string) error {
	if actor.Role != "admin" {
		return ErrForbidden
	}
	target, err := s.store.GetUserByID(ctx, targetUserID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if err := s.store.DisableUserTOTP(ctx, target.ID); err != nil {
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.totp_reset",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("reset two-factor authentication for %q", target.Username),
	})
	return nil
}

// Authenticate validates an opaque access/session token and returns its user & session.
func (s *Service) Authenticate(ctx context.Context, rawToken, clientIP string) (store.User, store.Session, error) {
	user, sess, _, err := s.AuthenticateSession(ctx, rawToken, clientIP)
	return user, sess, err
}

// AuthenticateSession validates an opaque access/session token, returning whether an active
// web session's expiry was slid forward so callers can reissue the session cookie.
// If the token matches a known session that has expired or been revoked, ErrSessionExpired
// (which wraps ErrUnauthorized) is returned.
func (s *Service) AuthenticateSession(ctx context.Context, rawToken, clientIP string) (store.User, store.Session, bool, error) {
	if rawToken == "" {
		return store.User{}, store.Session{}, false, ErrUnauthorized
	}

	sess, err := s.store.GetSessionByTokenHash(ctx, hashOpaqueToken(rawToken))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, store.Session{}, false, ErrUnauthorized
		}
		return store.User{}, store.Session{}, false, err
	}

	now := s.now().UTC()
	if sess.RevokedAt != nil || !sess.ExpiresAt.After(now) {
		return store.User{}, store.Session{}, false, ErrSessionExpired
	}

	user, err := s.store.GetUserByID(ctx, sess.UserID)
	if err != nil || user.Disabled {
		return store.User{}, store.Session{}, false, ErrUnauthorized
	}
	user, err = s.enforceManagedProfileOwner(ctx, user)
	if err != nil {
		return store.User{}, store.Session{}, false, ErrUnauthorized
	}

	renewed := false
	if sess.ClientKind == "web" && sess.ExpiresAt.Sub(now) < webSessionRenewWindow {
		newExp := now.Add(webSessionTTL)
		if err := s.store.ExtendSession(ctx, sess.ID, clientIP, newExp); err == nil {
			sess.ExpiresAt = newExp
			renewed = true
		}
	} else if now.Sub(sess.LastSeenAt) > time.Minute {
		_ = s.store.TouchSession(ctx, sess.ID, clientIP)
	}
	return user, sess, renewed, nil
}

// ReloadUser reads a signed-in user again, for a connection that stays open while an admin may change
// what they can see. An admin being treated as a member on this connection stays one.
func (s *Service) ReloadUser(ctx context.Context, user store.User) (store.User, error) {
	fresh, err := s.store.GetUserByID(ctx, user.ID)
	if err != nil {
		return store.User{}, err
	}
	if fresh.Disabled {
		return store.User{}, ErrAccountDisabled
	}
	if user.Role != "admin" {
		fresh.Role = user.Role
	}
	return s.enforceManagedProfileOwner(ctx, fresh)
}

// enforceManagedProfileOwner verifies that a managed profile's owning account exists and is
// active, and clamps the profile's effective content rating to the owner's cap.
func (s *Service) enforceManagedProfileOwner(ctx context.Context, user store.User) (store.User, error) {
	if !user.IsManaged() {
		return user, nil
	}
	owner, err := s.store.GetUserByID(ctx, user.OwnerID)
	if err != nil {
		return store.User{}, err
	}
	if owner.Disabled {
		return store.User{}, ErrAccountDisabled
	}
	if ownerMax := owner.EffectiveMaxContentRating(); ownerMax != "" {
		user.MaxContentRating = store.StricterContentRating(user.EffectiveMaxContentRating(), ownerMax)
	}
	return user, nil
}

// Refresh rotates an app session's access and refresh tokens.
func (s *Service) Refresh(ctx context.Context, rawRefreshToken, clientIP string) (AuthResult, error) {
	if allowed, retryAfter := s.limiter.Check("refresh:"+clientIP, ""); !allowed {
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}
	if rawRefreshToken == "" {
		s.limiter.RecordFailure("refresh:"+clientIP, "")
		return AuthResult{}, ErrUnauthorized
	}
	oldRefreshHash := hashOpaqueToken(rawRefreshToken)
	sess, err := s.store.GetSessionByRefreshHash(ctx, oldRefreshHash)
	if errors.Is(err, store.ErrNotFound) {
		if prev, perr := s.store.GetSessionByPrevRefreshHash(ctx, oldRefreshHash); perr == nil {
			// A refresh token that was already rotated away came back, so two parties hold the
			// session (RFC 9700 §4.14.2). End it: whichever of them is the thief loses access.
			if prev.RevokedAt == nil {
				_ = s.store.RevokeSession(ctx, prev.ID)
			}
			_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "auth.refresh_reuse",
				ActorID:   prev.UserID,
				ClientIP:  clientIP,
				Detail:    fmt.Sprintf("rotated refresh token reused; session %s revoked", prev.ID),
			})
		}
	}
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("refresh:"+clientIP, "")
			return AuthResult{}, ErrUnauthorized
		}
		return AuthResult{}, err
	}
	now := s.now().UTC()
	if sess.RevokedAt != nil || sess.RefreshExpiresAt == nil || !sess.RefreshExpiresAt.After(now) {
		s.limiter.RecordFailure("refresh:"+clientIP, "")
		return AuthResult{}, ErrUnauthorized
	}

	user, err := s.store.GetUserByID(ctx, sess.UserID)
	if err != nil || user.Disabled {
		s.limiter.RecordFailure("refresh:"+clientIP, "")
		return AuthResult{}, ErrUnauthorized
	}
	user, err = s.enforceManagedProfileOwner(ctx, user)
	if err != nil {
		s.limiter.RecordFailure("refresh:"+clientIP, "")
		return AuthResult{}, ErrUnauthorized
	}

	newAccess, err := randomToken(32)
	if err != nil {
		return AuthResult{}, err
	}
	newRefresh, err := randomToken(32)
	if err != nil {
		return AuthResult{}, err
	}
	newExp := now.Add(appAccessTokenTTL)
	newRefreshExp := now.Add(appRefreshTokenTTL)

	if err := s.store.RotateSessionTokens(ctx, sess.ID, oldRefreshHash, hashOpaqueToken(newAccess), hashOpaqueToken(newRefresh), newExp, newRefreshExp, clientIP); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("refresh:"+clientIP, "")
			return AuthResult{}, ErrUnauthorized
		}
		return AuthResult{}, err
	}

	sess.ExpiresAt = newExp
	sess.RefreshExpiresAt = &newRefreshExp
	return AuthResult{
		User:         user,
		Session:      sess,
		AccessToken:  newAccess,
		RefreshToken: newRefresh,
	}, nil
}

// RevokeSession revokes a session if owned by actor or if actor is an admin.
func (s *Service) RevokeSession(ctx context.Context, actor store.User, sessionID, clientIP string) error {
	sess, err := s.store.GetSessionByID(ctx, sessionID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if sess.UserID != actor.ID && actor.Role != "admin" {
		return ErrForbidden
	}
	if err := s.store.RevokeSession(ctx, sessionID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.session_revoked",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("session %s revoked", sessionID),
	})
	return nil
}

// ListSessions returns active sessions for the given user.
func (s *Service) ListSessions(ctx context.Context, userID string) ([]store.Session, error) {
	return s.store.ListUserSessions(ctx, userID)
}

// StartDeviceFlow initiates RFC 8628 device authorization for TV/mobile apps.
func (s *Service) StartDeviceFlow(ctx context.Context, clientName, clientIP string) (DeviceStartResult, error) {
	if allowed, retryAfter := s.limiter.Check("device_start:"+clientIP, ""); !allowed {
		return DeviceStartResult{}, &RateLimitError{RetryAfter: retryAfter}
	}
	s.limiter.RecordFailure("device_start:"+clientIP, "")

	if clientName == "" {
		clientName = "Lune App"
	}
	rawDeviceCode, err := randomToken(32)
	if err != nil {
		return DeviceStartResult{}, err
	}
	userCode, err := generateUserCode()
	if err != nil {
		return DeviceStartResult{}, err
	}

	dc := store.DeviceCode{
		DeviceCodeHash: hashOpaqueToken(rawDeviceCode),
		UserCode:       userCode,
		ClientName:     clientName,
		ClientIP:       clientIP,
		ExpiresAt:      s.now().UTC().Add(deviceCodeTTL),
	}
	if err := s.store.CreateDeviceCode(ctx, dc); err != nil {
		return DeviceStartResult{}, err
	}

	return DeviceStartResult{
		DeviceCode: rawDeviceCode,
		UserCode:   userCode,
		ExpiresIn:  int(deviceCodeTTL.Seconds()),
		Interval:   devicePollInterval,
	}, nil
}

// ApproveDeviceFlow authorizes a pending user_code on behalf of an authenticated user.
func (s *Service) ApproveDeviceFlow(ctx context.Context, actor store.User, userCode, clientIP string) error {
	if allowed, retryAfter := s.limiter.Check("device_approve:"+clientIP, "device_approve:"+actor.ID); !allowed {
		return &RateLimitError{RetryAfter: retryAfter}
	}
	normalized := normalizeUserCode(userCode)
	if err := s.store.ApproveDeviceCode(ctx, normalized, actor.ID, s.now().UTC()); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("device_approve:"+clientIP, "device_approve:"+actor.ID)
			return ErrNotFound
		}
		return err
	}
	s.limiter.RecordSuccess("device_approve:"+clientIP, "device_approve:"+actor.ID)
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.device_approved",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("device code %s approved", normalized),
	})
	return nil
}

// PendingDevice describes a device waiting for approval, so the approver can check it is theirs.
type PendingDevice struct {
	UserCode    string
	ClientName  string
	ClientIP    string
	RequestedAt time.Time
	ExpiresAt   time.Time
}

// LookupDeviceFlow returns the pending device behind userCode without approving it. It shares
// ApproveDeviceFlow's rate limit, so it cannot be used to guess codes faster.
func (s *Service) LookupDeviceFlow(ctx context.Context, actor store.User, userCode, clientIP string) (PendingDevice, error) {
	if allowed, retryAfter := s.limiter.Check("device_approve:"+clientIP, "device_approve:"+actor.ID); !allowed {
		return PendingDevice{}, &RateLimitError{RetryAfter: retryAfter}
	}
	normalized := normalizeUserCode(userCode)
	dc, err := s.store.GetPendingDeviceCode(ctx, normalized, s.now().UTC())
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("device_approve:"+clientIP, "device_approve:"+actor.ID)
			return PendingDevice{}, ErrNotFound
		}
		return PendingDevice{}, err
	}
	return PendingDevice{
		UserCode:    dc.UserCode,
		ClientName:  dc.ClientName,
		ClientIP:    dc.ClientIP,
		RequestedAt: dc.CreatedAt,
		ExpiresAt:   dc.ExpiresAt,
	}, nil
}

// DenyDeviceFlow rejects a pending user_code so the requesting device cannot sign in with it.
func (s *Service) DenyDeviceFlow(ctx context.Context, actor store.User, userCode, clientIP string) error {
	if allowed, retryAfter := s.limiter.Check("device_approve:"+clientIP, "device_approve:"+actor.ID); !allowed {
		return &RateLimitError{RetryAfter: retryAfter}
	}
	normalized := normalizeUserCode(userCode)
	if err := s.store.DenyDeviceCode(ctx, normalized, s.now().UTC()); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("device_approve:"+clientIP, "device_approve:"+actor.ID)
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.device_denied",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("device code %s denied", normalized),
	})
	return nil
}

// PollDeviceFlow exchanges an approved device_code for app access + refresh tokens.
func (s *Service) PollDeviceFlow(ctx context.Context, rawDeviceCode, clientIP, userAgent string) (AuthResult, error) {
	if allowed, retryAfter := s.limiter.Check("device_poll:"+clientIP, ""); !allowed {
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}
	if rawDeviceCode == "" {
		s.limiter.RecordFailure("device_poll:"+clientIP, "")
		return AuthResult{}, ErrUnauthorized
	}
	now := s.now().UTC()
	codeHash := hashOpaqueToken(rawDeviceCode)
	dc, consumedNow, err := s.store.ConsumeApprovedDeviceCode(ctx, codeHash, now)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			s.limiter.RecordFailure("device_poll:"+clientIP, "")
			return AuthResult{}, ErrDeviceExpired
		}
		return AuthResult{}, err
	}
	if !dc.ExpiresAt.After(now) {
		s.clearDevicePollInterval(codeHash)
		s.limiter.RecordFailure("device_poll:"+clientIP, "")
		return AuthResult{}, ErrDeviceExpired
	}

	if consumedNow {
		s.clearDevicePollInterval(codeHash)
		if dc.ApprovedUserID == "" {
			return AuthResult{}, ErrDeviceExpired
		}
		user, err := s.store.GetUserByID(ctx, dc.ApprovedUserID)
		if err != nil || user.Disabled {
			return AuthResult{}, ErrUnauthorized
		}
		user, err = s.enforceManagedProfileOwner(ctx, user)
		if err != nil {
			return AuthResult{}, ErrUnauthorized
		}
		_ = s.store.TouchUserLastLogin(ctx, user.ID)
		if refreshed, err := s.store.GetUserByID(ctx, user.ID); err == nil {
			user = refreshed
		}
		res, err := s.issueSession(ctx, user, "app", dc.ClientName, clientIP, userAgent)
		if err != nil {
			return AuthResult{}, err
		}
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "auth.device_login",
			ActorID:   user.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("device %q authenticated", dc.ClientName),
		})
		return res, nil
	}

	switch dc.Status {
	case "pending":
		if wait := s.checkDevicePollInterval(codeHash, now); wait > 0 {
			return AuthResult{}, &RateLimitError{RetryAfter: wait}
		}
		return AuthResult{}, ErrDevicePending
	case "denied":
		s.clearDevicePollInterval(codeHash)
		return AuthResult{}, ErrDeviceDenied
	default:
		s.clearDevicePollInterval(codeHash)
		s.limiter.RecordFailure("device_poll:"+clientIP, "")
		return AuthResult{}, ErrDeviceExpired
	}
}

func (s *Service) checkDevicePollInterval(codeHash string, now time.Time) time.Duration {
	minInterval := time.Duration(devicePollInterval) * time.Second
	s.devicePollMu.Lock()
	defer s.devicePollMu.Unlock()

	if len(s.deviceLastPoll) > 1024 {
		for k, ts := range s.deviceLastPoll {
			if now.Sub(ts) > deviceCodeTTL {
				delete(s.deviceLastPoll, k)
			}
		}
	}
	if last, ok := s.deviceLastPoll[codeHash]; ok {
		if elapsed := now.Sub(last); elapsed < minInterval {
			return minInterval - elapsed
		}
	}
	s.deviceLastPoll[codeHash] = now
	return 0
}

func (s *Service) clearDevicePollInterval(codeHash string) {
	s.devicePollMu.Lock()
	delete(s.deviceLastPoll, codeHash)
	s.devicePollMu.Unlock()
}

// ListAuditEvents returns recent security events (admin-only at the API layer).
func (s *Service) ListAuditEvents(ctx context.Context, limit int) ([]store.AuditEvent, error) {
	return s.store.ListAuditEvents(ctx, limit)
}

// AuditPeople names the accounts audit events refer to (admin-only at the API layer).
func (s *Service) AuditPeople(ctx context.Context, ids, usernames []string) ([]store.AuditPerson, error) {
	return s.store.AuditPeople(ctx, ids, usernames)
}

// AuditTitles names the library items audit events refer to (admin-only at the API layer).
func (s *Service) AuditTitles(ctx context.Context, ids []string) ([]store.AuditTitle, error) {
	return s.store.AuditTitles(ctx, ids)
}

// ListUsers returns all user accounts (admin-only).
func (s *Service) ListUsers(ctx context.Context) ([]store.User, error) {
	return s.store.ListUsers(ctx)
}

// CreateUser creates a new member or admin account (admin-only).
func (s *Service) CreateUser(ctx context.Context, actor store.User, username, displayName, password, role, clientIP string) (store.User, error) {
	detail, err := s.CreateUserWithAccess(ctx, actor, CreateUserRequest{
		Username:    username,
		DisplayName: displayName,
		Password:    password,
		Role:        role,
	}, clientIP)
	if err != nil {
		return store.User{}, err
	}
	return detail.User, nil
}

// UpdateUser toggles disabled state and/or resets password (admin-only).
func (s *Service) UpdateUser(ctx context.Context, actor store.User, targetID string, disabled *bool, newPassword *string, clientIP string) (store.User, error) {
	detail, err := s.UpdateUserDetailed(ctx, actor, targetID, UpdateUserRequest{
		Disabled: disabled,
		Password: newPassword,
	}, clientIP)
	if err != nil {
		return store.User{}, err
	}
	return detail.User, nil
}

// CanDeleteUser checks whether actor is allowed to delete targetID without performing the deletion.
func (s *Service) CanDeleteUser(ctx context.Context, actor store.User, targetID string) error {
	if targetID == actor.ID {
		return fmt.Errorf("%w: cannot delete your own account", ErrValidation)
	}
	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if target.Role == "admin" && !target.Disabled {
		if admins, err := s.store.CountActiveAdmins(ctx); err == nil && admins <= 1 {
			return fmt.Errorf("%w: cannot delete the last active administrator", ErrValidation)
		}
	}
	return nil
}

// CanDisableUser checks whether actor is allowed to disable targetID without mutating state.
func (s *Service) CanDisableUser(ctx context.Context, actor store.User, targetID string) error {
	if targetID == actor.ID {
		return fmt.Errorf("%w: cannot disable your own account", ErrValidation)
	}
	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if target.Role == "admin" && !target.Disabled {
		if admins, err := s.store.CountActiveAdmins(ctx); err == nil && admins <= 1 {
			return fmt.Errorf("%w: cannot disable the last active administrator", ErrValidation)
		}
	}
	return nil
}

// DeleteUser removes a user account (protecting self and the last active administrator).
func (s *Service) DeleteUser(ctx context.Context, actor store.User, targetID, clientIP string) error {
	if err := s.CanDeleteUser(ctx, actor, targetID); err != nil {
		return err
	}
	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	managedProfiles, _ := s.store.ListManagedProfilesByOwner(ctx, targetID)
	if err := s.store.DeleteUser(ctx, targetID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if target.AvatarPath != "" {
		_ = os.Remove(target.AvatarPath)
	}
	for _, mp := range managedProfiles {
		if mp.AvatarPath != "" {
			_ = os.Remove(mp.AvatarPath)
		}
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.user_deleted",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("deleted user %q", target.Username),
	})
	return nil
}

func (s *Service) issueSession(ctx context.Context, user store.User, clientKind, clientName, clientIP, userAgent string) (AuthResult, error) {
	accessToken, err := randomToken(32)
	if err != nil {
		return AuthResult{}, err
	}

	now := s.now().UTC()
	sess := store.Session{
		ID:         uuid.NewString(),
		UserID:     user.ID,
		TokenHash:  hashOpaqueToken(accessToken),
		ClientName: clientName,
		ClientKind: clientKind,
		IPAddress:  clientIP,
		UserAgent:  userAgent,
	}

	var refreshToken string
	if clientKind == "app" {
		refreshToken, err = randomToken(32)
		if err != nil {
			return AuthResult{}, err
		}
		sess.RefreshHash = hashOpaqueToken(refreshToken)
		sess.ExpiresAt = now.Add(appAccessTokenTTL)
		re := now.Add(appRefreshTokenTTL)
		sess.RefreshExpiresAt = &re
	} else {
		sess.ExpiresAt = now.Add(webSessionTTL)
	}

	if err := s.store.CreateSession(ctx, sess); err != nil {
		return AuthResult{}, err
	}

	return AuthResult{
		User:         user,
		Session:      sess,
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
	}, nil
}

func normalizePairCode(code string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(code)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// loadPairTicketsLocked lazily restores persisted tickets once. Caller holds pairMu.
func (s *Service) loadPairTicketsLocked(now time.Time) {
	if s.pairLoaded {
		return
	}
	s.pairLoaded = true
	if s.store == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), pairTicketPersistLimit)
	defer cancel()
	raw, err := s.store.GetSetting(ctx, pairTicketsSettingKey)
	if err != nil || raw == "" {
		return
	}
	var saved map[string]pairTicket
	if json.Unmarshal([]byte(raw), &saved) != nil {
		return
	}
	for k, t := range saved {
		if _, exists := s.pairTickets[k]; !exists && now.Before(t.ExpiresAt) {
			s.pairTickets[k] = t
		}
	}
}

// savePairTicketsLocked persists the current ticket set. Caller holds pairMu. Failures are
// non-fatal: tickets still work until the next restart.
func (s *Service) savePairTicketsLocked() {
	if s.store == nil {
		return
	}
	raw, err := json.Marshal(s.pairTickets)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), pairTicketPersistLimit)
	defer cancel()
	_ = s.store.SetSetting(ctx, pairTicketsSettingKey, string(raw))
}

func (s *Service) prunePairTicketsLocked(now time.Time) bool {
	changed := false
	for k, t := range s.pairTickets {
		if !now.Before(t.ExpiresAt) {
			delete(s.pairTickets, k)
			changed = true
		}
	}
	return changed
}

// SetPairCodeKey sets the server-side key used to hash one-time pairing codes. Pass the
// shared Airlock secret: Airlock hashes the same codes with it (airlock.HashPairCode), and
// pair tickets are matched to devices by that hash. Keys shorter than 16 bytes disable
// pair tickets.
func (s *Service) SetPairCodeKey(key []byte) {
	s.pairMu.Lock()
	defer s.pairMu.Unlock()
	if len(key) < 16 {
		s.pairCodeKey = nil
		return
	}
	s.pairCodeKey = append([]byte(nil), key...)
}

// pairCodeHashLocked returns the keyed hash of a normalized pairing code, or "" when no
// key is configured. Caller holds pairMu.
func (s *Service) pairCodeHashLocked(norm string) string {
	if len(s.pairCodeKey) == 0 || norm == "" {
		return ""
	}
	return hashLowEntropyCode(s.pairCodeKey, PairCodeHashDomain, norm)
}

// CreatePairTicket binds a short-lived, single-use Lune sign-in ticket to an Airlock pairing code
// so a TV or native app can complete Airlock admission and Lune sign-in with one code.
// When pendingApproval is true, the ticket stays valid up to 24 hours while awaiting admin approval.
// Several tickets per user may be open at once (pairing two TVs back to back); the oldest beyond
// maxPairTicketsPerUser is dropped.
func (s *Service) CreatePairTicket(userID, rawCode, clientName, issuedByID, issuedByUsername string, expiresAt time.Time, pendingApproval bool) {
	uid := strings.TrimSpace(userID)
	norm := normalizePairCode(rawCode)
	if uid == "" || norm == "" {
		return
	}
	now := s.now().UTC()
	maxTTL := 15 * time.Minute
	if pendingApproval {
		maxTTL = 24 * time.Hour
	}
	if expiresAt.IsZero() || expiresAt.Sub(now) > maxTTL {
		expiresAt = now.Add(maxTTL)
	}
	s.pairMu.Lock()
	defer s.pairMu.Unlock()
	h := s.pairCodeHashLocked(norm)
	if h == "" {
		return
	}
	s.loadPairTicketsLocked(now)
	s.prunePairTicketsLocked(now)
	for {
		oldestKey, n := "", 0
		for k, t := range s.pairTickets {
			if t.UserID != uid {
				continue
			}
			n++
			if oldestKey == "" || t.CreatedAt.Before(s.pairTickets[oldestKey].CreatedAt) {
				oldestKey = k
			}
		}
		if n < maxPairTicketsPerUser {
			break
		}
		delete(s.pairTickets, oldestKey)
	}
	s.pairTickets[h] = pairTicket{
		UserID:           uid,
		ClientName:       strings.TrimSpace(clientName),
		IssuedByID:       strings.TrimSpace(issuedByID),
		IssuedByUsername: strings.TrimSpace(issuedByUsername),
		CreatedAt:        now,
		ExpiresAt:        expiresAt,
	}
	s.savePairTicketsLocked()
}

// BindPairTicketDevice pins the pairing ticket for codeHash to the Airlock deviceID that used that
// code, and extends expiry up to 24h when the device is pending admin approval. Redeem does not
// depend on this (Airlock also records the code hash on the device), but binding early stops
// any other device from using the ticket.
func (s *Service) BindPairTicketDevice(userID, codeHash, deviceID string, pending bool) {
	uid := strings.TrimSpace(userID)
	devID := strings.TrimSpace(deviceID)
	ch := strings.TrimSpace(codeHash)
	if uid == "" || devID == "" || ch == "" {
		return
	}
	now := s.now().UTC()
	s.pairMu.Lock()
	defer s.pairMu.Unlock()
	s.loadPairTicketsLocked(now)
	t, ok := s.pairTickets[ch]
	if !ok || t.UserID != uid || t.DeviceID != "" {
		return
	}
	t.DeviceID = devID
	if pending && t.ExpiresAt.Before(now.Add(24*time.Hour)) {
		t.ExpiresAt = now.Add(24 * time.Hour)
	}
	s.pairTickets[ch] = t
	s.savePairTicketsLocked()
}

// CancelPairTicketForDevice removes any pending pairing ticket bound to a revoked Airlock device.
func (s *Service) CancelPairTicketForDevice(deviceID string) {
	devID := strings.TrimSpace(deviceID)
	if devID == "" {
		return
	}
	s.pairMu.Lock()
	defer s.pairMu.Unlock()
	s.loadPairTicketsLocked(s.now().UTC())
	changed := false
	for k, t := range s.pairTickets {
		if t.DeviceID == devID {
			delete(s.pairTickets, k)
			changed = true
		}
	}
	if changed {
		s.savePairTicketsLocked()
	}
}

// RedeemPairTicket exchanges a single-use pairing code for a Lune session after the device has
// passed Airlock. verifyDevice must confirm the requesting Airlock device is active, belongs
// to userID, and is the device that used this code: either boundDeviceID, or (if the bind event
// has not arrived yet) the device whose recorded pairing-code hash equals codeHash. It must return
// ErrForbidden when the device does not match. rateKey scopes failure rate limiting (the Airlock
// device ID, so households sharing a CGNAT address don't throttle each other); it falls back to clientIP.
func (s *Service) RedeemPairTicket(
	ctx context.Context,
	rawCode, clientKind, clientName, clientIP, userAgent, rateKey string,
	verifyDevice func(userID, boundDeviceID, codeHash string) error,
) (AuthResult, PairTicketMeta, error) {
	rk := strings.TrimSpace(rateKey)
	if rk == "" {
		rk = clientIP
	}
	rlKey := "pair_ticket:" + rk
	if allowed, retryAfter := s.limiter.Check(rlKey, ""); !allowed {
		return AuthResult{}, PairTicketMeta{}, &RateLimitError{RetryAfter: retryAfter}
	}
	norm := normalizePairCode(rawCode)
	if norm == "" {
		s.limiter.RecordFailure(rlKey, "")
		return AuthResult{}, PairTicketMeta{}, ErrPairTicketInvalid
	}
	now := s.now().UTC()

	s.pairMu.Lock()
	h := s.pairCodeHashLocked(norm)
	s.loadPairTicketsLocked(now)
	if s.prunePairTicketsLocked(now) {
		s.savePairTicketsLocked()
	}
	ticket, ok := s.pairTickets[h]
	s.pairMu.Unlock()

	if !ok {
		s.limiter.RecordFailure(rlKey, "")
		return AuthResult{}, PairTicketMeta{}, ErrPairTicketInvalid
	}

	if verifyDevice != nil {
		if err := verifyDevice(ticket.UserID, ticket.DeviceID, h); err != nil {
			s.limiter.RecordFailure(rlKey, "")
			if errors.Is(err, ErrForbidden) {
				return AuthResult{}, PairTicketMeta{}, ErrPairTicketWrongDevice
			}
			return AuthResult{}, PairTicketMeta{}, err
		}
	}

	// Atomically consume the ticket after device verification succeeds.
	s.pairMu.Lock()
	ticket, ok = s.pairTickets[h]
	if ok {
		delete(s.pairTickets, h)
		s.savePairTicketsLocked()
	}
	s.pairMu.Unlock()
	if !ok || !now.Before(ticket.ExpiresAt) {
		s.limiter.RecordFailure(rlKey, "")
		return AuthResult{}, PairTicketMeta{}, ErrPairTicketInvalid
	}

	user, err := s.store.GetUserByID(ctx, ticket.UserID)
	if err != nil {
		s.limiter.RecordFailure(rlKey, "")
		return AuthResult{}, PairTicketMeta{}, ErrPairTicketInvalid
	}
	if user.Disabled {
		return AuthResult{}, PairTicketMeta{}, ErrAccountDisabled
	}

	kind := strings.ToLower(strings.TrimSpace(clientKind))
	if kind != "web" && kind != "app" {
		kind = "app"
	}
	name := strings.TrimSpace(clientName)
	if name == "" {
		name = ticket.ClientName
	}
	if name == "" {
		name = "Paired TV"
	}

	res, err := s.issueSession(ctx, user, kind, name, clientIP, userAgent)
	if err != nil {
		return AuthResult{}, PairTicketMeta{}, err
	}
	s.limiter.RecordSuccess(rlKey, "")
	auditActorID := user.ID
	detail := fmt.Sprintf("signed in %s %q via one-code pairing ticket", kind, name)
	if ticket.IssuedByID != "" && ticket.IssuedByID != user.ID {
		auditActorID = ticket.IssuedByID
		detail = fmt.Sprintf("signed in %s %q as @%s via admin-issued pairing code (issued by @%s)", kind, name, user.Username, ticket.IssuedByUsername)
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.pair_ticket_redeemed",
		ActorID:   auditActorID,
		ClientIP:  clientIP,
		Detail:    detail,
	})
	return res, PairTicketMeta{IssuedByID: ticket.IssuedByID, IssuedByUsername: ticket.IssuedByUsername}, nil
}

// ListHouseholdProfiles returns active profiles scoped strictly to caller's household.
func (s *Service) ListHouseholdProfiles(ctx context.Context, caller store.User) ([]store.User, error) {
	profiles, err := s.store.ListHouseholdProfiles(ctx, caller.HouseholdOwnerID())
	if err != nil {
		return nil, err
	}
	var ownerMax string
	for _, p := range profiles {
		if !p.IsManaged() {
			ownerMax = p.EffectiveMaxContentRating()
			break
		}
	}
	if ownerMax != "" {
		for i := range profiles {
			if profiles[i].IsManaged() {
				profiles[i].MaxContentRating = store.StricterContentRating(profiles[i].EffectiveMaxContentRating(), ownerMax)
			}
		}
	}
	return profiles, nil
}

// SwitchProfile switches an authenticated session to another profile within the caller's household,
// verifying its Argon2id PIN (with AuthRateLimiter protection) when configured.
//
// When a managed profile switches to a profile with fewer restrictions (the owner, a non-Kids
// profile from a Kids one, or a looser content-rating cap) and the target has no PIN of its own,
// the household owner must approve: with the owner's PIN when set (sent as pin), otherwise the
// owner's password. See SwitchRequirementFor.
func (s *Service) SwitchProfile(ctx context.Context, actor store.User, curSession store.Session, targetID, pin, password, clientKind, clientName, clientIP, userAgent string) (AuthResult, error) {
	targetID = strings.TrimSpace(targetID)
	if targetID == "" {
		return AuthResult{}, fmt.Errorf("%w: profile_id is required", ErrValidation)
	}
	if clientKind == "" {
		clientKind = curSession.ClientKind
	}
	if clientKind == "" {
		clientKind = "web"
	}
	if clientKind != "web" && clientKind != "app" {
		return AuthResult{}, fmt.Errorf("%w: client_kind must be 'web' or 'app'", ErrValidation)
	}
	if clientName == "" {
		clientName = curSession.ClientName
	}
	if clientName == "" {
		if clientKind == "web" {
			clientName = "Lune Web"
		} else {
			clientName = "Lune App"
		}
	}

	limitIP := "pin:" + clientIP
	if allowed, retryAfter := s.pinLimiter.Check(limitIP, ""); !allowed {
		s.auditPINRateLimited(ctx, actor.ID, clientIP, targetID)
		return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
	}

	target, err := s.store.GetUserByID(ctx, targetID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			_ = VerifyPassword(pin, dummyHash)
			s.pinLimiter.RecordFailure(limitIP, "")
			return AuthResult{}, ErrNotFound
		}
		return AuthResult{}, err
	}
	if target.HouseholdOwnerID() != actor.HouseholdOwnerID() {
		return AuthResult{}, fmt.Errorf("%w: profile does not belong to your household", ErrForbidden)
	}
	if target.Disabled {
		return AuthResult{}, ErrAccountDisabled
	}
	target, err = s.enforceManagedProfileOwner(ctx, target)
	if err != nil {
		if errors.Is(err, ErrAccountDisabled) {
			return AuthResult{}, ErrAccountDisabled
		}
		return AuthResult{}, err
	}
	if !target.HouseholdVisible && target.ID != actor.ID && target.ID != actor.HouseholdOwnerID() {
		return AuthResult{}, fmt.Errorf("%w: profile is not available for household switching", ErrForbidden)
	}

	var owner store.User
	if actor.IsManaged() {
		owner, err = s.store.GetUserByID(ctx, actor.OwnerID)
		if err != nil {
			return AuthResult{}, err
		}
	}
	pin = strings.TrimSpace(pin)
	requirement := SwitchRequirementFor(actor, owner, target)
	// Lockouts are keyed by whose secret is being guessed: the target's PIN, or the owner's PIN
	// or password. Keying by target alone would let a profile try the owner's PIN once per
	// sibling profile.
	secretOwner := target
	if requirement == SwitchRequiresOwnerPIN || requirement == SwitchRequiresOwnerPassword {
		secretOwner = owner
	}
	limitTarget := "pin:" + secretOwner.ID
	if requirement != SwitchRequiresNothing {
		if allowed, retryAfter := s.pinLimiter.Check(limitIP, limitTarget); !allowed {
			s.auditPINRateLimited(ctx, actor.ID, clientIP, targetID)
			return AuthResult{}, &RateLimitError{RetryAfter: retryAfter}
		}
	}
	switch requirement {
	case SwitchRequiresPIN:
		if pin == "" {
			return AuthResult{}, ErrPINRequired
		}
		if !VerifyPIN(pin, target.PINHash) {
			s.recordPINFailure(ctx, clientIP, actor.ID, target, secretOwner.ID)
			return AuthResult{}, ErrInvalidPIN
		}
		s.pinLimiter.RecordSuccess(limitIP, limitTarget)
	case SwitchRequiresOwnerPIN:
		if pin == "" {
			return AuthResult{}, ErrOwnerPINRequired
		}
		if !VerifyPIN(pin, owner.PINHash) {
			s.recordPINFailure(ctx, clientIP, actor.ID, target, secretOwner.ID)
			return AuthResult{}, ErrInvalidPIN
		}
		s.pinLimiter.RecordSuccess(limitIP, limitTarget)
	case SwitchRequiresOwnerPassword:
		if password == "" {
			return AuthResult{}, ErrOwnerPasswordRequired
		}
		if !VerifyPassword(password, owner.PasswordHash) {
			s.recordPINFailure(ctx, clientIP, actor.ID, target, secretOwner.ID)
			return AuthResult{}, ErrInvalidOwnerPassword
		}
		s.pinLimiter.RecordSuccess(limitIP, limitTarget)
	}

	_ = s.store.TouchUserLastLogin(ctx, target.ID)
	if refreshed, err := s.store.GetUserByID(ctx, target.ID); err == nil {
		if enforced, err := s.enforceManagedProfileOwner(ctx, refreshed); err == nil {
			target = enforced
		} else {
			target = refreshed
		}
	}
	res, err := s.issueSession(ctx, target, clientKind, clientName, clientIP, userAgent)
	if err != nil {
		return AuthResult{}, err
	}
	if curSession.ID != "" {
		_ = s.store.RevokeSession(ctx, curSession.ID)
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.profile_switched",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("switched profile from %q to %q (%s)", actor.Username, target.Username, clientKind),
	})
	return res, nil
}

// Switch requirements reported by SwitchRequirementFor and ProfileSummaryDTO.switch_requires.
const (
	SwitchRequiresNothing       = ""
	SwitchRequiresPIN           = "pin"
	SwitchRequiresOwnerPIN      = "owner_pin"
	SwitchRequiresOwnerPassword = "owner_password"
)

// SwitchRequirementFor reports what actor must supply to switch to target. owner is actor's
// household owner and is only read when actor is a managed profile. Both users should carry
// their effective (owner-clamped) content-rating caps.
func SwitchRequirementFor(actor, owner, target store.User) string {
	if target.ID == actor.ID {
		return SwitchRequiresNothing
	}
	if target.PINHash != "" {
		return SwitchRequiresPIN
	}
	if !switchLiftsRestrictions(actor, target) {
		return SwitchRequiresNothing
	}
	if owner.PINHash != "" {
		return SwitchRequiresOwnerPIN
	}
	return SwitchRequiresOwnerPassword
}

// switchLiftsRestrictions reports whether a managed actor switching to target would gain
// access it does not have: the owner's account, leaving Kids mode, or a looser rating cap.
// Household owners never lift restrictions by switching (they manage every profile anyway).
func switchLiftsRestrictions(actor, target store.User) bool {
	if !actor.IsManaged() {
		return false
	}
	if !target.IsManaged() {
		return true
	}
	if actor.IsKids && !target.IsKids {
		return true
	}
	return !store.IsContentRatingCapWithin(target.EffectiveMaxContentRating(), actor.EffectiveMaxContentRating())
}

// SetOwnPIN sets, changes, or clears the authenticated user's profile-switch PIN.
// Kids profiles cannot modify their PIN.
func (s *Service) SetOwnPIN(ctx context.Context, actor store.User, newPIN, currentPassword, currentPIN, clientIP string) (bool, error) {
	if actor.IsKids {
		return false, fmt.Errorf("%w: kids profiles cannot modify their PIN", ErrForbidden)
	}
	fresh, err := s.store.GetUserByID(ctx, actor.ID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return false, ErrNotFound
		}
		return false, err
	}
	// Changing or clearing an existing PIN needs proof: the current PIN, or the account
	// password (top-level accounts only; managed profiles have none and are reset by their owner).
	// Setting a first PIN needs neither, but a supplied password is still checked.
	limitIP, limitTarget := "pinchg:"+clientIP, "pinchg:"+fresh.ID
	if allowed, retryAfter := s.limiter.Check(limitIP, limitTarget); !allowed {
		return false, &RateLimitError{RetryAfter: retryAfter}
	}
	if fresh.PINHash != "" {
		switch {
		case currentPIN != "":
			if !VerifyPIN(strings.TrimSpace(currentPIN), fresh.PINHash) {
				s.limiter.RecordFailure(limitIP, limitTarget)
				return false, ErrInvalidPIN
			}
		case currentPassword != "" && fresh.PasswordHash != "":
			if !VerifyPassword(currentPassword, fresh.PasswordHash) {
				s.limiter.RecordFailure(limitIP, limitTarget)
				return false, ErrInvalidCurrentPassword
			}
		default:
			return false, ErrCurrentPINRequired
		}
		s.limiter.RecordSuccess(limitIP, limitTarget)
	} else if currentPassword != "" && !VerifyPassword(currentPassword, fresh.PasswordHash) {
		s.limiter.RecordFailure(limitIP, limitTarget)
		return false, ErrInvalidCurrentPassword
	}

	newPIN = strings.TrimSpace(newPIN)
	if newPIN == "" {
		if err := s.store.UpdateUserPIN(ctx, fresh.ID, ""); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return false, ErrNotFound
			}
			return false, err
		}
		_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "auth.pin_cleared",
			ActorID:   fresh.ID,
			ClientIP:  clientIP,
			Detail:    fmt.Sprintf("cleared profile PIN for %q", fresh.Username),
		})
		return false, nil
	}

	hash, err := HashPIN(newPIN)
	if err != nil {
		return false, fmt.Errorf("%w: %v", ErrValidation, err)
	}
	if err := s.store.UpdateUserPIN(ctx, fresh.ID, hash); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return false, ErrNotFound
		}
		return false, err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.pin_set",
		ActorID:   fresh.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated profile PIN for %q", fresh.Username),
	})
	return true, nil
}

func (s *Service) auditPINRateLimited(ctx context.Context, actorID, clientIP, targetID string) {
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.pin_rate_limited",
		ActorID:   actorID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("blocked profile switch to %q (rate limited)", targetID),
	})
}

func (s *Service) recordPINFailure(ctx context.Context, clientIP, actorID string, target store.User, secretOwnerID string) {
	locked, retryAfter := s.pinLimiter.RecordFailure("pin:"+clientIP, "pin:"+secretOwnerID)
	detail := fmt.Sprintf("failed profile PIN for %q", target.Username)
	if locked {
		detail += fmt.Sprintf("; locked for %s", retryAfter.Round(time.Second))
		s.onLockoutMu.RLock()
		fn := s.onLockout
		s.onLockoutMu.RUnlock()
		if fn != nil {
			fn(clientIP, "repeated profile PIN lockouts")
		}
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.pin_failed",
		ActorID:   actorID,
		ClientIP:  clientIP,
		Detail:    detail,
	})
}

func (s *Service) recordLoginFailure(ctx context.Context, clientIP, username, reason string) {
	locked, retryAfter := s.limiter.RecordFailure(clientIP, strings.ToLower(username))
	detail := fmt.Sprintf("failed login for %q (%s)", username, reason)
	if locked {
		detail += fmt.Sprintf("; locked for %s", retryAfter.Round(time.Second))
		s.onLockoutMu.RLock()
		fn := s.onLockout
		s.onLockoutMu.RUnlock()
		if fn != nil {
			fn(clientIP, "repeated auth lockouts")
		}
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "auth.failed",
		ClientIP:  clientIP,
		Detail:    detail,
	})
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// Unambiguous uppercase alphabet (no 0/O/1/I/L) for TV remote readability.
const userCodeAlphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

func generateUserCode() (string, error) {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	chars := make([]byte, 8)
	for i := range b {
		chars[i] = userCodeAlphabet[int(b[i])%len(userCodeAlphabet)]
	}
	return string(chars[:4]) + "-" + string(chars[4:]), nil
}

func normalizeUserCode(raw string) string {
	clean := strings.ToUpper(strings.TrimSpace(raw))
	clean = strings.ReplaceAll(clean, " ", "")
	clean = strings.ReplaceAll(clean, "-", "")
	if len(clean) == 8 {
		return clean[:4] + "-" + clean[4:]
	}
	return strings.ToUpper(strings.TrimSpace(raw))
}
