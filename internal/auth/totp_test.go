package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestTOTPGenerateVerifyAndRecovery(t *testing.T) {
	secret, err := GenerateTOTPSecret()
	if err != nil {
		t.Fatalf("GenerateTOTPSecret failed: %v", err)
	}
	if len(secret) < 16 {
		t.Fatalf("expected base32 secret >= 16 chars, got %q", secret)
	}

	uri := BuildTOTPURI("dan", secret)
	if uri == "" {
		t.Fatalf("expected non-empty otpauth URI")
	}

	now := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	key, err := totpBase32.DecodeString(secret)
	if err != nil {
		t.Fatalf("decode secret: %v", err)
	}
	code := computeTOTPAtStep(key, now.Unix()/totpPeriodSeconds)

	if !VerifyTOTPCode(secret, code, now) {
		t.Fatalf("expected valid TOTP code %s to verify", code)
	}
	// Adjacent 30s step should also verify (clock skew tolerance).
	if !VerifyTOTPCode(secret, code, now.Add(30*time.Second)) {
		t.Fatalf("expected +1 step skew to verify")
	}
	// +2 steps (60s) should fail.
	if VerifyTOTPCode(secret, code, now.Add(60*time.Second)) {
		t.Fatalf("expected +2 step skew to fail")
	}

	plain, hashes, err := GenerateRecoveryCodes()
	if err != nil {
		t.Fatalf("GenerateRecoveryCodes failed: %v", err)
	}
	if len(plain) != recoveryCodeCount || len(hashes) != recoveryCodeCount {
		t.Fatalf("expected %d recovery codes, got %d", recoveryCodeCount, len(plain))
	}

	ok, rem, _ := consumeRecoveryCode(plain[0], hashes)
	if !ok || len(rem) != recoveryCodeCount-1 {
		t.Fatalf("expected recovery code to match and be consumed")
	}
	// Reuse must fail.
	if ok2, _, _ := consumeRecoveryCode(plain[0], rem); ok2 {
		t.Fatalf("expected consumed recovery code to fail on reuse")
	}
}

func TestRecoveryCodesUseArgon2idAndAcceptLegacyDigests(t *testing.T) {
	plain, hashes, err := GenerateRecoveryCodes()
	if err != nil {
		t.Fatalf("GenerateRecoveryCodes: %v", err)
	}
	for i, h := range hashes {
		if !strings.HasPrefix(h, "$argon2id$") {
			t.Fatalf("hash %d is not Argon2id: %q", i, h)
		}
		if strings.Contains(h, legacyRecoveryCodeDigest(normalizeRecoveryCode(plain[i]))) {
			t.Fatalf("hash %d embeds the legacy SHA-256 digest", i)
		}
	}
	// Same plaintext twice must not produce the same stored value (salted).
	again, err := hashArgon2id(normalizeRecoveryCode(plain[0]))
	if err != nil || again == hashes[0] {
		t.Fatalf("recovery hashes are not salted: err=%v", err)
	}

	// Lower case and spaces are accepted as the same code.
	loose := strings.ToLower(strings.Replace(plain[1], "-", " ", 1))
	ok, rem, _ := consumeRecoveryCode(loose, hashes)
	if !ok || len(rem) != recoveryCodeCount-1 {
		t.Fatalf("normalized recovery code did not match")
	}

	// Codes stored before the Argon2id switch (unsalted SHA-256) still work once, mixed
	// with new hashes, and are removed when used.
	const legacyCode = "ABCD-EFGH"
	mixed := append([]string{legacyRecoveryCodeDigest(normalizeRecoveryCode(legacyCode))}, rem...)
	ok, rem2, _ := consumeRecoveryCode(legacyCode, mixed)
	if !ok || len(rem2) != len(mixed)-1 {
		t.Fatalf("legacy recovery code did not match")
	}
	for _, h := range rem2 {
		if !strings.HasPrefix(h, "$argon2id$") {
			t.Fatalf("legacy hash left behind after use: %q", h)
		}
	}
	if ok, _, _ := consumeRecoveryCode(legacyCode, rem2); ok {
		t.Fatalf("legacy recovery code reused")
	}
}

func TestRecoveryCodeShapeGate(t *testing.T) {
	for _, bad := range []string{"", "123456", "ABCD-EFG", "ABCD-EFGHJ", "ABCD-EFG0", "ABCD-EFGI", "ABCD-EF!H"} {
		if isRecoveryCodeShape(normalizeRecoveryCode(bad)) {
			t.Errorf("isRecoveryCodeShape(%q) = true", bad)
		}
	}
	for _, good := range []string{"ABCD-EFGH", "abcd efgh", "Z9Z9Z9Z9", " 2345-6789 "} {
		if !isRecoveryCodeShape(normalizeRecoveryCode(good)) {
			t.Errorf("isRecoveryCodeShape(%q) = false", good)
		}
	}
}

func TestRecoveryCodeReportsBusyArgonQueue(t *testing.T) {
	plain, hashes, err := GenerateRecoveryCodes()
	if err != nil {
		t.Fatalf("GenerateRecoveryCodes: %v", err)
	}

	// Saturate the Argon2id gate: every slot taken and the public wait queue full.
	saved := argonLimiter
	gate := newArgonGate(1)
	gate.slots <- struct{}{}
	gate.waiting.Store(publicArgonQueue)
	argonLimiter = gate
	t.Cleanup(func() { argonLimiter = saved })

	ok, rem, err := consumeRecoveryCode(plain[0], hashes)
	if !errors.Is(err, ErrServerBusy) || ok || len(rem) != len(hashes) {
		t.Fatalf("busy queue: ok=%v remaining=%d err=%v; want ErrServerBusy with nothing consumed", ok, len(rem), err)
	}

	svc := NewService(nil, nil)
	user := store.User{ID: "u1", TOTPSecret: "JBSWY3DPEHPK3PXP", TOTPRecoveryHashes: `["` + strings.Join(hashes, `","`) + `"]`}
	if ok, err := svc.verifyUserTOTPOrRecovery(context.Background(), user, plain[0], "198.51.100.1"); !errors.Is(err, ErrServerBusy) || ok {
		t.Fatalf("verifyUserTOTPOrRecovery on busy queue: ok=%v err=%v; want ErrServerBusy", ok, err)
	}

	// Legacy digests need no Argon2id, so they still verify while the queue is full.
	legacy := []string{legacyRecoveryCodeDigest("ABCDEFGH")}
	if ok, _, err := consumeRecoveryCode("ABCD-EFGH", legacy); err != nil || !ok {
		t.Fatalf("legacy code on busy queue: ok=%v err=%v", ok, err)
	}
}
