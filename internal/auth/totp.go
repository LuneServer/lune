package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	totpIssuer        = "Lune"
	totpPeriodSeconds = 30
	totpDigits        = 6
	totpSkewSteps     = 1
	recoveryCodeCount = 8
)

var totpBase32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateTOTPSecret creates a cryptographically random 160-bit Base32 TOTP secret.
func GenerateTOTPSecret() (string, error) {
	raw := make([]byte, 20)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return totpBase32.EncodeToString(raw), nil
}

// BuildTOTPURI constructs a standard otpauth:// URI for authenticator apps.
func BuildTOTPURI(username, secret string) string {
	label := url.PathEscape(totpIssuer + ":" + username)
	q := url.Values{}
	q.Set("secret", secret)
	q.Set("issuer", totpIssuer)
	q.Set("algorithm", "SHA1")
	q.Set("digits", "6")
	q.Set("period", "30")
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// VerifyTOTPCode validates a 6-digit RFC 6238 TOTP code against secret at time now
// allowing +-1 time step (30s) for clock skew.
func VerifyTOTPCode(secret, code string, now time.Time) bool {
	_, ok := VerifyTOTPCodeStep(secret, code, now)
	return ok
}

// VerifyTOTPCodeStep is VerifyTOTPCode that also returns the time step the code matched, so
// callers can refuse a code that has already been used (RFC 6238 §5.2).
func VerifyTOTPCodeStep(secret, code string, now time.Time) (int64, bool) {
	code = normalizeTOTPCode(code)
	if len(code) != totpDigits {
		return 0, false
	}
	key, err := totpBase32.DecodeString(strings.ToUpper(strings.TrimSpace(secret)))
	if err != nil || len(key) == 0 {
		return 0, false
	}
	step := now.UTC().Unix() / totpPeriodSeconds
	for delta := int64(-totpSkewSteps); delta <= totpSkewSteps; delta++ {
		expected := computeTOTPAtStep(key, step+delta)
		if subtle.ConstantTimeCompare([]byte(code), []byte(expected)) == 1 {
			return step + delta, true
		}
	}
	return 0, false
}

func computeTOTPAtStep(key []byte, step int64) string {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(step))
	mac := hmac.New(sha1.New, key)
	_, _ = mac.Write(buf[:])
	sum := mac.Sum(nil)

	offset := sum[len(sum)-1] & 0x0f
	binCode := (uint32(sum[offset])&0x7f)<<24 |
		(uint32(sum[offset+1])&0xff)<<16 |
		(uint32(sum[offset+2])&0xff)<<8 |
		(uint32(sum[offset+3]) & 0xff)

	return fmt.Sprintf("%06d", binCode%1_000_000)
}

func normalizeTOTPCode(code string) string {
	var b strings.Builder
	for _, r := range code {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

const recoveryCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

// GenerateRecoveryCodes generates 8 human-readable one-time recovery codes (XXXX-XXXX)
// along with their Argon2id (PHC) hashes for storage. Each code carries only 40 bits and
// lives as long as two-factor stays enabled, so it gets the same slow, salted hash as a
// password rather than a fast digest.
func GenerateRecoveryCodes() (plain []string, hashes []string, err error) {
	plain = make([]string, 0, recoveryCodeCount)
	hashes = make([]string, 0, recoveryCodeCount)
	buf := make([]byte, 8)
	for i := 0; i < recoveryCodeCount; i++ {
		if _, err := rand.Read(buf); err != nil {
			return nil, nil, err
		}
		var raw [8]byte
		for j := 0; j < 8; j++ {
			raw[j] = recoveryCodeAlphabet[int(buf[j])%len(recoveryCodeAlphabet)]
		}
		code := string(raw[:4]) + "-" + string(raw[4:])
		h, err := hashArgon2id(normalizeRecoveryCode(code))
		if err != nil {
			return nil, nil, err
		}
		plain = append(plain, code)
		hashes = append(hashes, h)
	}
	return plain, hashes, nil
}

// normalizeRecoveryCode strips spaces and dashes and upper-cases, so "abcd-efgh",
// "ABCD EFGH" and "ABCDEFGH" are the same code.
func normalizeRecoveryCode(code string) string {
	return strings.ToUpper(strings.NewReplacer("-", "", " ", "").Replace(strings.TrimSpace(code)))
}

// isRecoveryCodeShape reports whether a normalized code could be a recovery code. It
// keeps six-digit TOTP codes (and junk) from costing several Argon2id verifications.
func isRecoveryCodeShape(norm string) bool {
	if len(norm) != 8 {
		return false
	}
	for i := 0; i < len(norm); i++ {
		if strings.IndexByte(recoveryCodeAlphabet, norm[i]) < 0 {
			return false
		}
	}
	return true
}

// legacyRecoveryCodeDigest is the unsalted SHA-256 format recovery codes were stored in
// before Argon2id. It is only used to verify codes issued before the switch; a matched
// legacy code is consumed like any other, so legacy hashes disappear as they are used or
// when the user next regenerates codes.
func legacyRecoveryCodeDigest(norm string) string {
	sum := sha256.Sum256([]byte("lune-recovery:" + norm))
	return hex.EncodeToString(sum[:])
}

// consumeRecoveryCode checks code against stored hashes (Argon2id, or legacy SHA-256)
// and returns (matched, remainingHashes). It is reached from login, so Argon2id checks use
// the public hash queue: when that queue is full it returns ErrServerBusy, which callers
// must pass up (503) rather than count as a wrong code.
func consumeRecoveryCode(code string, hashes []string) (bool, []string, error) {
	norm := normalizeRecoveryCode(code)
	if !isRecoveryCodeShape(norm) {
		return false, hashes, nil
	}
	legacy := ""
	for i, h := range hashes {
		var matched bool
		if strings.HasPrefix(h, "$argon2id$") {
			ok, err := VerifyPasswordPublic(norm, h)
			if err != nil {
				return false, hashes, err
			}
			matched = ok
		} else {
			if legacy == "" {
				legacy = legacyRecoveryCodeDigest(norm)
			}
			matched = subtle.ConstantTimeCompare([]byte(legacy), []byte(h)) == 1
		}
		if matched {
			remaining := make([]string, 0, len(hashes)-1)
			remaining = append(remaining, hashes[:i]...)
			remaining = append(remaining, hashes[i+1:]...)
			return true, remaining, nil
		}
	}
	return false, hashes, nil
}
