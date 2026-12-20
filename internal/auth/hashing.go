package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
)

// PairCodeHashDomain separates pairing-code hashes from every other use of the shared
// Airlock secret. airlock.HashPairCode uses the same domain and construction.
const PairCodeHashDomain = "lune-airlock:pair-code:v1:"

// hashOpaqueToken hashes a high-entropy random token (at least 128 bits from crypto/rand:
// session and refresh tokens, scoped API keys, device codes, invite tokens) for storage
// and lookup. An unsalted fast hash is right here: brute-forcing a 2^128 input space is
// infeasible, and lookups must be by exact hash.
//
// Never pass a password, PIN or short human-typed code. Use HashPassword/HashPIN or
// hashArgon2id for long-lived secrets (recovery codes) and hashLowEntropyCode for
// short-lived codes that need exact-match lookup (pairing codes).
func hashOpaqueToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// hashLowEntropyCode hashes a short human-typed code (such as an 8-character pairing code,
// about 40 bits) with HMAC-SHA256 under a server-side key. Exact-match lookup keeps working,
// but stored hashes cannot be brute-forced offline without the key, which is kept outside
// the database. Callers still enforce short TTLs and rate limits on guesses.
func hashLowEntropyCode(key []byte, domain, code string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(domain))
	m.Write([]byte(code))
	return hex.EncodeToString(m.Sum(nil))
}
