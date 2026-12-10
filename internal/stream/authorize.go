package stream

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// streamAuthRecheck is how long a successful stream authorization is trusted before access is
// checked again. HLS players fetch a segment every few seconds, so this keeps database work per
// segment low while revoking a session or library access still stops playback within seconds.
const streamAuthRecheck = 30 * time.Second

type authSessionKey struct{}

// WithAuthSession records the signed-in session that requested playback, so the stream URLs
// minted for it stop working when that session is signed out or revoked.
func WithAuthSession(ctx context.Context, sessionID string) context.Context {
	return context.WithValue(ctx, authSessionKey{}, sessionID)
}

func authSessionFromContext(ctx context.Context) string {
	v, _ := ctx.Value(authSessionKey{}).(string)
	return v
}

var errStreamRevoked = errors.New("stream access revoked")

// authorizeStream checks that the account is active (every request, as before) and that the
// signed-in session behind the token and the account's access to the item are still valid
// (cached per token for streamAuthRecheck). A disabled account yields ErrForbidden; a revoked
// session or lost access yields errStreamRevoked.
func (s *Service) authorizeStream(ctx context.Context, claims TokenClaims) error {
	user, err := s.effectiveUser(ctx, claims.UserID)
	if err != nil {
		return err
	}

	key := claims.SessionID + "|" + claims.AuthSessionID + "|" + claims.ItemID
	now := s.now()
	s.authMu.Lock()
	until, cached := s.authOK[key]
	s.authMu.Unlock()
	if cached && now.Before(until) {
		return nil
	}

	// Tokens minted before sessions were bound carry no session ID; they expire within
	// streamTokenTTL of the upgrade and are only checked against the account and item.
	if claims.AuthSessionID != "" {
		sess, err := s.store.GetSessionByID(ctx, claims.AuthSessionID)
		if err != nil || sess.RevokedAt != nil || sess.UserID != claims.UserID {
			return errStreamRevoked
		}
		end := sess.ExpiresAt
		if sess.RefreshExpiresAt != nil {
			// App access tokens are short-lived and refreshed; the session lasts as long as its
			// refresh token.
			end = *sess.RefreshExpiresAt
		}
		if !now.UTC().Before(end) {
			return errStreamRevoked
		}
	}
	item, err := s.store.GetMediaItem(ctx, claims.ItemID)
	if err != nil {
		return errStreamRevoked
	}
	if ok, err := s.store.CanUserAccessLibrary(ctx, user, item.LibraryID); err != nil || !ok {
		return errStreamRevoked
	}
	if ok, err := s.store.CanUserAccessItemRating(ctx, user, item); err != nil || !ok {
		return errStreamRevoked
	}

	s.authMu.Lock()
	if len(s.authOK) > 4096 {
		for k, exp := range s.authOK {
			if !now.Before(exp) {
				delete(s.authOK, k)
			}
		}
	}
	s.authOK[key] = now.Add(streamAuthRecheck)
	s.authMu.Unlock()
	return nil
}

// writeStreamAuthError answers a request authorizeStream refused.
func writeStreamAuthError(w http.ResponseWriter, err error) {
	if errors.Is(err, errStreamRevoked) {
		// 410, not 401/403: the token is genuine, so the edge guard must not count this as a
		// forged-token strike against the viewer's IP (a whole household shares it).
		http.Error(w, "stream access is no longer allowed", http.StatusGone)
		return
	}
	http.Error(w, "account disabled or unavailable", http.StatusForbidden)
}

// effectiveUser loads an active account with a managed profile's content rating clamped to
// its owner's, the same way sign-in does.
func (s *Service) effectiveUser(ctx context.Context, userID string) (store.User, error) {
	u, err := s.store.GetUserByID(ctx, userID)
	if err != nil || u.Disabled {
		return store.User{}, ErrForbidden
	}
	if u.IsManaged() {
		owner, err := s.store.GetUserByID(ctx, u.OwnerID)
		if err != nil || owner.Disabled {
			return store.User{}, ErrForbidden
		}
		if ownerMax := owner.EffectiveMaxContentRating(); ownerMax != "" {
			u.MaxContentRating = store.StricterContentRating(u.EffectiveMaxContentRating(), ownerMax)
		}
	}
	return u, nil
}
