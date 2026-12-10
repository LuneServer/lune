package security

import (
	"testing"
	"time"
)

func TestCheckDetailedReportsAccountWideOnlyLock(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	l := NewAuthRateLimiterWithClock(func() time.Time { return now }, 10*time.Minute, 5, 30*time.Second, 15*time.Minute)
	// 20 failures from four addresses lock the account everywhere.
	for _, ip := range []string{"a", "b", "c", "d"} {
		for i := 0; i < 5; i++ {
			l.RecordFailure(ip, "owner")
		}
	}
	allowed, _, onlyGlobal := l.CheckDetailed("e", "owner")
	if allowed || !onlyGlobal {
		t.Fatalf("fresh address: allowed=%v onlyGlobal=%v, want locked by the account-wide bucket only", allowed, onlyGlobal)
	}
	allowed, _, onlyGlobal = l.CheckDetailed("a", "owner")
	if allowed || onlyGlobal {
		t.Fatalf("guessing address: allowed=%v onlyGlobal=%v, want locked by its own buckets too", allowed, onlyGlobal)
	}
}

func TestPINRateLimiterLocksSecretAfterFiveFailures(t *testing.T) {
	l := NewPINRateLimiter()
	for i := 0; i < 5; i++ {
		l.RecordFailure("pin:ip-"+string(rune('a'+i)), "pin:owner")
	}
	if allowed, wait := l.Check("pin:ip-z", "pin:owner"); allowed || wait <= 0 {
		t.Fatalf("PIN guessed from five addresses: allowed=%v wait=%v, want locked", allowed, wait)
	}
}
