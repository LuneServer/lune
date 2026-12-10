package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync/atomic"

	"golang.org/x/crypto/argon2"
)

const (
	argonTime        uint32 = 3
	argonMemory      uint32 = 64 * 1024 // 64 MiB
	argonThreads     uint8  = 2
	argonKeyLen      uint32 = 32
	argonSaltLen            = 16
	MaxPasswordBytes        = 256
)

// ErrServerBusy is returned when too many Argon2id operations are already queued. Each one
// holds argonMemory of RAM, so unauthenticated callers (login, setup, invites) fail fast with
// this instead of piling up and exhausting the server's memory.
var ErrServerBusy = errors.New("server is busy; try again shortly")

const (
	// publicArgonQueue bounds how many unauthenticated hash operations may wait for a slot.
	publicArgonQueue int32 = 32
	// internalArgonQueue bounds waiting for authenticated callers (PIN checks, password changes).
	internalArgonQueue int32 = 256
)

// argonGate caps concurrent Argon2id operations so memory use stays bounded at
// cap(slots) * argonMemory no matter how many requests arrive at once.
type argonGate struct {
	slots   chan struct{}
	waiting atomic.Int32
}

func newArgonGate(n int) *argonGate {
	if n < 1 {
		n = 1
	}
	return &argonGate{slots: make(chan struct{}, n)}
}

// acquire takes a slot, waiting only while fewer than maxWaiting callers are queued.
func (g *argonGate) acquire(maxWaiting int32) bool {
	select {
	case g.slots <- struct{}{}:
		return true
	default:
	}
	if g.waiting.Add(1) > maxWaiting {
		g.waiting.Add(-1)
		return false
	}
	g.slots <- struct{}{}
	g.waiting.Add(-1)
	return true
}

func (g *argonGate) release() { <-g.slots }

// argonConcurrency allows up to 4 hashes at once (256 MiB at 64 MiB each), fewer on small hosts.
func argonConcurrency() int {
	n := runtime.NumCPU()
	if n > 4 {
		n = 4
	}
	if n < 2 {
		n = 2
	}
	return n
}

var argonLimiter = newArgonGate(argonConcurrency())

// dummyHash is verified when a username does not exist to equalize login timing.
var dummyHash string

func init() {
	h, err := HashPassword("lune-timing-equalization-placeholder")
	if err == nil {
		dummyHash = h
	}
}

// HashPassword hashes a plaintext password using Argon2id encoded in PHC format.
func HashPassword(password string) (string, error) {
	if len(password) < 8 {
		return "", errors.New("password must be at least 8 characters")
	}
	if len(password) > MaxPasswordBytes {
		return "", fmt.Errorf("password must be at most %d bytes", MaxPasswordBytes)
	}
	return hashArgon2id(password)
}

// HashPIN validates a 4-to-8-digit numeric PIN and hashes it using Argon2id in PHC format.
func HashPIN(pin string) (string, error) {
	if len(pin) < 4 || len(pin) > 8 {
		return "", errors.New("PIN must be between 4 and 8 digits")
	}
	for i := 0; i < len(pin); i++ {
		if pin[i] < '0' || pin[i] > '9' {
			return "", errors.New("PIN must contain only digits")
		}
	}
	return hashArgon2id(pin)
}

// VerifyPIN compares a plaintext PIN against a PHC-formatted Argon2id hash.
func VerifyPIN(pin, encoded string) bool {
	if pin == "" || encoded == "" {
		return false
	}
	return VerifyPassword(pin, encoded)
}

func hashArgon2id(secret string) (string, error) {
	if !argonLimiter.acquire(internalArgonQueue) {
		return "", ErrServerBusy
	}
	defer argonLimiter.release()
	salt := make([]byte, argonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}
	key := argon2.IDKey([]byte(secret), salt, argonTime, argonMemory, argonThreads, argonKeyLen)
	return fmt.Sprintf(
		"$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version,
		argonMemory,
		argonTime,
		argonThreads,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key),
	), nil
}

// VerifyPassword compares a plaintext password against a PHC-formatted Argon2id hash.
// It is for authenticated callers; when the hash queue is full it reports a mismatch.
func VerifyPassword(password, encoded string) bool {
	ok, _ := verifyPasswordQueued(password, encoded, internalArgonQueue)
	return ok
}

// VerifyPasswordPublic is VerifyPassword for unauthenticated entry points. It returns
// ErrServerBusy instead of queueing behind many other hashes, so callers can answer 503
// without counting the attempt as a failed login.
func VerifyPasswordPublic(password, encoded string) (bool, error) {
	return verifyPasswordQueued(password, encoded, publicArgonQueue)
}

func verifyPasswordQueued(password, encoded string, maxWaiting int32) (bool, error) {
	if len(password) > MaxPasswordBytes {
		return false, nil
	}
	if !argonLimiter.acquire(maxWaiting) {
		return false, ErrServerBusy
	}
	defer argonLimiter.release()
	return verifyArgon2id(password, encoded), nil
}

func verifyArgon2id(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}

	var version int
	if _, err := fmt.Sscanf(parts[2], "v=%d", &version); err != nil || version != argon2.Version {
		return false
	}

	var memory, iterations uint32
	var threads uint8
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &memory, &iterations, &threads); err != nil {
		return false
	}

	salt, err := base64.RawStdEncoding.DecodeString(parts[4])
	if err != nil {
		return false
	}
	expected, err := base64.RawStdEncoding.DecodeString(parts[5])
	if err != nil {
		return false
	}

	actual := argon2.IDKey([]byte(password), salt, iterations, memory, threads, uint32(len(expected)))
	return subtle.ConstantTimeCompare(actual, expected) == 1
}
