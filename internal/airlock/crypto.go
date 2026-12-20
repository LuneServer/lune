// Package airlock implements Lune Airlock ("lune-airlock"), a minimal, auditable,
// zero-dependency Go stdlib admission front door that owns all public-facing ports.
package airlock

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	HeaderAirlockToken = "X-Lune-Airlock-Token"
	// HeaderAirlockError carries a machine-readable Airlock status (device_revoked, pending_approval) for token holders.
	HeaderAirlockError       = "X-Lune-Airlock-Error"
	HeaderAirlockStamp       = "X-Lune-Airlock-Stamp"
	HeaderAirlockCtrl        = "X-Lune-Airlock-Ctrl"
	CookieNameSecure         = "__Host-lune_airlock"
	CookieNamePlain          = "lune_airlock"
	DefaultPairingTTL        = 10 * time.Minute
	DefaultMaxDevicesPerUser = 8
	maxOpenPairingsPerUser   = 5
	DefaultCookieMaxAge      = 400 * 24 * time.Hour
	StampTimestampSkew       = 60 * time.Second
	pairingAlphabet          = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
)

var (
	ErrInvalidToken       = errors.New("invalid token")
	ErrExpiredToken       = errors.New("expired token")
	ErrDeviceNotFound     = errors.New("airlock device not found")
	ErrDeviceLimitReached = errors.New("maximum admitted devices reached for user")
)

type KnockClaims struct {
	Nonce           string    `json:"n"`
	Kind            string    `json:"k"` // "invite" | "admit"
	Label           string    `json:"l,omitempty"`
	UserID          string    `json:"u,omitempty"`
	Username        string    `json:"un,omitempty"`
	Redirect        string    `json:"r,omitempty"`
	RequireApproval bool      `json:"ra,omitempty"`
	MaxUses         int       `json:"m"`
	ExpiresAt       time.Time `json:"e"`
}

// ForwardStamp is verified by Lune on every request forwarded from lune-airlock.
// Invariant: a stamp identifies a device, client IP, and protocol — NEVER a user login.
type ForwardStamp struct {
	DeviceID string
	ClientIP string
	Proto    string
	UnixTS   int64
}

func LoadOrGenerateSecret(secretPath string) ([]byte, error) {
	if raw, err := os.ReadFile(secretPath); err == nil {
		return DecodeSecret(string(raw))
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(secretPath), 0o750); err != nil {
		return nil, err
	}
	tmp := secretPath + ".tmp"
	if err := os.WriteFile(tmp, []byte(hex.EncodeToString(buf)+"\n"), 0o600); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, secretPath); err != nil {
		_ = os.Remove(tmp)
		return nil, err
	}
	return buf, nil
}

func DecodeSecret(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if b, err := hex.DecodeString(s); err == nil && len(b) >= 16 {
		return b, nil
	}
	if len(s) < 16 {
		return nil, errors.New("airlock secret must be at least 16 bytes")
	}
	return []byte(s), nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	_, err := rand.Read(b)
	return hex.EncodeToString(b), err
}

func HashToken(raw string) string {
	sum := sha256.Sum256([]byte("lune-airlock:tok:v1:" + raw))
	return hex.EncodeToString(sum[:])
}

// PairCodeHashDomain separates pairing-code hashes from every other use of the shared
// secret. Lune's auth service uses the same domain and construction for pair tickets.
const PairCodeHashDomain = "lune-airlock:pair-code:v1:"

// HashPairCode hashes a one-time pairing code with HMAC-SHA256 under the shared Airlock
// secret. A pairing code carries only about 40 bits, so an unkeyed hash stored on a device
// record could be brute-forced offline; with the key, a leaked state file or database alone
// is not enough. Lune matches pair tickets to devices by this value.
func HashPairCode(secret []byte, code string) string {
	m := hmac.New(sha256.New, secret)
	m.Write([]byte(PairCodeHashDomain))
	m.Write([]byte(NormalizePairingCode(code)))
	return hex.EncodeToString(m.Sum(nil))
}

func GeneratePairingCode() (string, error) {
	max := big.NewInt(int64(len(pairingAlphabet)))
	out := make([]byte, 8)
	for i := range out {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		out[i] = pairingAlphabet[n.Int64()]
	}
	return string(out[:4]) + "-" + string(out[4:]), nil
}

func NormalizePairingCode(code string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(strings.TrimSpace(code)) {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// SafeRedirectPath returns raw if it is a same-origin absolute path ("/x?y"), and "/"
// otherwise. It rejects scheme-relative and backslash forms ("//host", "/\\host") that
// browsers resolve to another origin, any backslash or control character (raw or
// percent-encoded in the path), and anything that parses with a scheme, host or user info.
func SafeRedirectPath(raw string) string {
	p := strings.TrimSpace(raw)
	if len(p) == 0 || p[0] != '/' {
		return "/"
	}
	if len(p) > 1 && (p[1] == '/' || p[1] == '\\') {
		return "/"
	}
	for _, r := range p {
		if r == '\\' || unicode.IsControl(r) {
			return "/"
		}
	}
	u, err := url.Parse(p)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil || u.Opaque != "" {
		return "/"
	}
	// Apply the same rules to the percent-decoded path ("/%2F/evil.com", "/%5Cevil.com",
	// "/%09/evil.com"), in case anything downstream decodes before resolving it.
	if strings.HasPrefix(u.Path, "//") {
		return "/"
	}
	for _, r := range u.Path {
		if r == '\\' || unicode.IsControl(r) {
			return "/"
		}
	}
	return p
}

func SignKnock(secret []byte, c KnockClaims) (string, error) {
	if len(secret) < 16 {
		return "", errors.New("airlock secret not configured")
	}
	if c.Nonce == "" {
		n, err := randomHex(16)
		if err != nil {
			return "", err
		}
		c.Nonce = n
	}
	if c.MaxUses <= 0 {
		c.MaxUses = 1
	}
	c.Redirect = SafeRedirectPath(c.Redirect)
	raw, err := json.Marshal(c)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding.EncodeToString(raw)
	return enc + "." + signB64(secret, "lune-airlock:knock:v1:"+enc), nil
}

func VerifyKnock(secret []byte, token string, now time.Time) (KnockClaims, error) {
	var c KnockClaims
	enc, sig, ok := strings.Cut(token, ".")
	if len(secret) < 16 || !ok || enc == "" || sig == "" || strings.Contains(sig, ".") || !verifyB64(secret, "lune-airlock:knock:v1:"+enc, sig) {
		return c, ErrInvalidToken
	}
	raw, err := base64.RawURLEncoding.DecodeString(enc)
	if err != nil || json.Unmarshal(raw, &c) != nil || c.Nonce == "" || c.ExpiresAt.IsZero() {
		return KnockClaims{}, ErrInvalidToken
	}
	if !now.Before(c.ExpiresAt) {
		return KnockClaims{}, ErrExpiredToken
	}
	c.Redirect = SafeRedirectPath(c.Redirect)
	if c.MaxUses <= 0 {
		c.MaxUses = 1
	}
	return c, nil
}

// WrapStreamURL wraps `/stream/{direct|hls|sub}/{token}[/{file}][?q]` in a revocable device-bound pass.
func WrapStreamURL(secret []byte, deviceID, streamURL string, expiresAt time.Time) string {
	if len(secret) < 16 || deviceID == "" || !strings.HasPrefix(streamURL, "/stream/") {
		return streamURL
	}
	p, q, hasQ := strings.Cut(streamURL, "?")
	tok := extractStreamToken(p)
	if tok == "" {
		return streamURL
	}
	exp := expiresAt.UTC().Unix()
	mac := signB64(secret, fmt.Sprintf("lune-airlock:stream:v1:%s:%d:%s", deviceID, exp, tok))
	if hasQ {
		return fmt.Sprintf("/_airlock/s/%s.%d.%s%s?%s", deviceID, exp, mac, p, q)
	}
	return fmt.Sprintf("/_airlock/s/%s.%d.%s%s", deviceID, exp, mac, p)
}

// VerifyStreamPass validates `/_airlock/s/{dev}.{exp}.{mac}/stream/...` and returns (deviceID, rewrittenPath, ok).
func VerifyStreamPass(secret []byte, reqPath string, now time.Time) (string, string, bool) {
	if len(secret) < 16 || !strings.HasPrefix(reqPath, "/_airlock/s/") || strings.Contains(reqPath, "..") || strings.Contains(reqPath, "//") {
		return "", "", false
	}
	passPart, tail, ok := strings.Cut(strings.TrimPrefix(reqPath, "/_airlock/s/"), "/")
	if !ok || !strings.HasPrefix(tail, "stream/") {
		return "", "", false
	}
	streamPath := "/" + tail
	tok := extractStreamToken(streamPath)
	f := strings.Split(passPart, ".")
	if tok == "" || len(f) != 3 || f[0] == "" || f[1] == "" || f[2] == "" {
		return "", "", false
	}
	exp, err := strconv.ParseInt(f[1], 10, 64)
	if err != nil || now.UTC().Unix() >= exp || !verifyB64(secret, fmt.Sprintf("lune-airlock:stream:v1:%s:%d:%s", f[0], exp, tok), f[2]) {
		return "", "", false
	}
	return f[0], streamPath, true
}

func extractStreamToken(p string) string {
	s := strings.Split(strings.TrimPrefix(path.Clean(p), "/"), "/")
	if len(s) >= 3 && s[0] == "stream" && s[2] != "" && (s[1] == "direct" || s[1] == "hls" || s[1] == "sub") {
		return s[2]
	}
	return ""
}

func SignForwardStamp(secret []byte, method, reqPath string, ts int64, deviceID, clientIP, proto string) string {
	payload := fmt.Sprintf("v1|%d|%s|%s|%s", ts, deviceID, clientIP, proto)
	return payload + "|" + signB64(secret, fmt.Sprintf("lune-airlock:stamp:v1:%s\n%s\n%s", strings.ToUpper(method), reqPath, payload))
}

func VerifyForwardStamp(secret []byte, method, reqPath, hdr string, now time.Time) (ForwardStamp, bool) {
	idx := strings.LastIndexByte(hdr, '|')
	if len(secret) < 16 || idx <= 0 || idx >= len(hdr)-1 {
		return ForwardStamp{}, false
	}
	payload, sig := hdr[:idx], hdr[idx+1:]
	if !verifyB64(secret, fmt.Sprintf("lune-airlock:stamp:v1:%s\n%s\n%s", strings.ToUpper(method), reqPath, payload), sig) {
		return ForwardStamp{}, false
	}
	p := strings.Split(payload, "|")
	if len(p) != 5 || p[0] != "v1" {
		return ForwardStamp{}, false
	}
	ts, err := strconv.ParseInt(p[1], 10, 64)
	if err != nil || abs64(now.UTC().Unix()-ts) > int64(StampTimestampSkew.Seconds()) {
		return ForwardStamp{}, false
	}
	return ForwardStamp{UnixTS: ts, DeviceID: p[2], ClientIP: p[3], Proto: p[4]}, true
}

func SignControl(secret []byte, method, reqPath string, ts int64, body []byte) string {
	sum := sha256.Sum256(body)
	return fmt.Sprintf("%d.%s", ts, signB64(secret, fmt.Sprintf("lune-airlock:ctrl:v1:%s\n%s\n%d\n%x", strings.ToUpper(method), reqPath, ts, sum)))
}

func VerifyControl(secret []byte, method, reqPath, hdr string, body []byte, now time.Time) bool {
	tsStr, sig, ok := strings.Cut(hdr, ".")
	if len(secret) < 16 || !ok {
		return false
	}
	ts, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil || abs64(now.UTC().Unix()-ts) > int64(StampTimestampSkew.Seconds()) {
		return false
	}
	sum := sha256.Sum256(body)
	return verifyB64(secret, fmt.Sprintf("lune-airlock:ctrl:v1:%s\n%s\n%d\n%x", strings.ToUpper(method), reqPath, ts, sum), sig)
}

func signB64(secret []byte, msg string) string {
	m := hmac.New(sha256.New, secret)
	_, _ = m.Write([]byte(msg))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func verifyB64(secret []byte, msg, sigB64 string) bool {
	got, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil {
		return false
	}
	m := hmac.New(sha256.New, secret)
	_, _ = m.Write([]byte(msg))
	return hmac.Equal(got, m.Sum(nil))
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
