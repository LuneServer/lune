package auth

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/store"
)

var testPairCodeKey = []byte("0123456789abcdef0123456789abcdef")

func TestPairTicketsSurviveRestartAndAllowSeveralOpenCodes(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.CreateUser(ctx, store.User{ID: "u-mom", Username: "mom", DisplayName: "Mom", PasswordHash: "x", Role: "member", AllLibraries: true}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	svc := NewService(db, nil)
	svc.SetPairCodeKey(testPairCodeKey)
	svc.now = func() time.Time { return now }

	// Two codes opened back to back (two TVs): both must stay valid.
	svc.CreatePairTicket("u-mom", "AAAA-1111", "Lounge", "u-mom", "mom", now.Add(24*time.Hour), true)
	svc.CreatePairTicket("u-mom", "BBBB-2222", "Bedroom", "u-mom", "mom", now.Add(24*time.Hour), true)
	// Airlock reports the code hash it recorded on the device; it must match the ticket key.
	codeHashA := airlock.HashPairCode(testPairCodeKey, "AAAA-1111")
	svc.BindPairTicketDevice("u-mom", codeHashA, "dev-a", true)

	// "Restart": a fresh service on the same database, 6 hours into the approval wait.
	now = now.Add(6 * time.Hour)
	restarted := NewService(db, nil)
	restarted.SetPairCodeKey(testPairCodeKey)
	restarted.now = func() time.Time { return now }

	allow := func(wantDevice string) func(string, string, string) error {
		return func(userID, bound, codeHash string) error {
			if userID != "u-mom" {
				return ErrForbidden
			}
			if bound != "" && bound != wantDevice {
				return ErrForbidden
			}
			return nil
		}
	}

	// The bound ticket is only usable by the device that paired with it.
	if _, _, err := restarted.RedeemPairTicket(ctx, "aaaa 1111", "app", "", "198.51.100.1", "test", "", allow("dev-other")); !errors.Is(err, ErrPairTicketWrongDevice) {
		t.Fatalf("wrong device redeem: got %v, want ErrPairTicketWrongDevice", err)
	}
	res, _, err := restarted.RedeemPairTicket(ctx, "aaaa 1111", "app", "", "198.51.100.1", "test", "", allow("dev-a"))
	if err != nil || res.User.ID != "u-mom" {
		t.Fatalf("redeem after restart: user=%q err=%v", res.User.ID, err)
	}
	if _, _, err := restarted.RedeemPairTicket(ctx, "AAAA-1111", "app", "", "198.51.100.1", "test", "", allow("dev-a")); !errors.Is(err, ErrPairTicketInvalid) {
		t.Fatalf("replay: got %v, want ErrPairTicketInvalid", err)
	}

	// The unbound second ticket (24h pending TTL, as the API requests) is still valid.
	if _, _, err := restarted.RedeemPairTicket(ctx, "BBBB2222", "app", "", "198.51.100.2", "test", "", allow("dev-b")); err != nil {
		t.Fatalf("second open code should survive: %v", err)
	}

	// Per-user cap keeps only the newest maxPairTicketsPerUser tickets.
	for i := 0; i < maxPairTicketsPerUser+2; i++ {
		now = now.Add(time.Second)
		restarted.CreatePairTicket("u-mom", "CODE"+string(rune('A'+i))+"000", "", "u-mom", "mom", time.Time{}, false)
	}
	n := 0
	restarted.pairMu.Lock()
	for _, tk := range restarted.pairTickets {
		if tk.UserID == "u-mom" {
			n++
		}
	}
	_, oldest := restarted.pairTickets[airlock.HashPairCode(testPairCodeKey, "CODEA000")]
	restarted.pairMu.Unlock()
	if n != maxPairTicketsPerUser || oldest {
		t.Fatalf("tickets for user = %d (oldest kept=%v), want %d with oldest dropped", n, oldest, maxPairTicketsPerUser)
	}
}

func TestPairCodeHashIsKeyedAndMatchesAirlock(t *testing.T) {
	for _, code := range []string{"AAAA-1111", "aaaa 1111", "ZX9K-P2QM"} {
		got := hashLowEntropyCode(testPairCodeKey, PairCodeHashDomain, normalizePairCode(code))
		if want := airlock.HashPairCode(testPairCodeKey, code); got != want {
			t.Fatalf("auth and airlock disagree on %q: %s vs %s", code, got, want)
		}
		if got == hashOpaqueToken("pair-ticket:"+normalizePairCode(code)) {
			t.Fatalf("pairing code %q hashed without a key", code)
		}
		other := hashLowEntropyCode([]byte("fedcba9876543210fedcba9876543210"), PairCodeHashDomain, normalizePairCode(code))
		if other == got {
			t.Fatalf("pairing code hash for %q does not depend on the key", code)
		}
	}
	if airlock.PairCodeHashDomain != PairCodeHashDomain {
		t.Fatalf("hash domains differ: %q vs %q", airlock.PairCodeHashDomain, PairCodeHashDomain)
	}
}

func TestPairTicketsDisabledWithoutKey(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.CreateUser(ctx, store.User{ID: "u1", Username: "u1", DisplayName: "U1", PasswordHash: "x", Role: "member", AllLibraries: true}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	svc := NewService(db, nil)
	svc.SetPairCodeKey([]byte("short"))
	svc.CreatePairTicket("u1", "AAAA-1111", "TV", "u1", "u1", time.Time{}, false)
	svc.pairMu.Lock()
	n := len(svc.pairTickets)
	svc.pairMu.Unlock()
	if n != 0 {
		t.Fatalf("pair ticket created without a usable key: %d tickets", n)
	}
	if _, _, err := svc.RedeemPairTicket(ctx, "AAAA-1111", "app", "", "198.51.100.1", "test", "", nil); !errors.Is(err, ErrPairTicketInvalid) {
		t.Fatalf("redeem without key: got %v, want ErrPairTicketInvalid", err)
	}
}
