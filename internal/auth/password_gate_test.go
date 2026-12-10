package auth

import (
	"errors"
	"testing"
)

func TestArgonGateFailsFastWhenQueueIsFull(t *testing.T) {
	g := newArgonGate(1)
	if !g.acquire(0) {
		t.Fatal("first acquire should get the free slot")
	}
	// The only slot is taken and no waiters are allowed: fail at once instead of blocking.
	if g.acquire(0) {
		t.Fatal("acquire with a full queue should fail")
	}
	g.release()
	if !g.acquire(0) {
		t.Fatal("acquire after release should succeed")
	}
	g.release()
}

func TestVerifyPasswordPublicReportsBusy(t *testing.T) {
	hash, err := HashPassword("correct horse battery")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	saved := argonLimiter
	t.Cleanup(func() { argonLimiter = saved })

	argonLimiter = newArgonGate(1)
	argonLimiter.slots <- struct{}{} // occupy the only slot
	argonLimiter.waiting.Store(publicArgonQueue)
	if ok, err := VerifyPasswordPublic("correct horse battery", hash); ok || !errors.Is(err, ErrServerBusy) {
		t.Fatalf("VerifyPasswordPublic under load = %v, %v; want ErrServerBusy", ok, err)
	}
	<-argonLimiter.slots
	argonLimiter.waiting.Store(0)
	if ok, err := VerifyPasswordPublic("correct horse battery", hash); !ok || err != nil {
		t.Fatalf("VerifyPasswordPublic when idle = %v, %v; want true", ok, err)
	}
}
