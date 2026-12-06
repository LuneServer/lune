package events

import (
	"context"
	"testing"
	"time"
)

func TestHubBroadcastAndUserScoping(t *testing.T) {
	hub := NewHub(context.Background())
	defer hub.Close()

	subA := hub.Subscribe("user-a")
	defer subA.Close()
	subB := hub.Subscribe("user-b")
	defer subB.Close()

	// Broadcast event reaches both users.
	hub.Publish(Event{Type: TypeLibraryUpdated, LibraryID: "lib-1", Added: 2})
	for name, sub := range map[string]*Subscription{"A": subA, "B": subB} {
		select {
		case got := <-sub.Events():
			if got.Type != TypeLibraryUpdated || got.LibraryID != "lib-1" || got.Added != 2 {
				t.Fatalf("sub %s got unexpected event: %+v", name, got)
			}
		case <-time.After(time.Second):
			t.Fatalf("sub %s timed out waiting for broadcast event", name)
		}
	}

	// User-scoped event only reaches user-a.
	hub.Publish(Event{Type: TypeUserStateChanged, UserID: "user-a", Reason: ReasonProgress})
	select {
	case got := <-subA.Events():
		if got.Type != TypeUserStateChanged || got.Reason != ReasonProgress {
			t.Fatalf("subA got unexpected event: %+v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("subA timed out waiting for user-scoped event")
	}

	select {
	case got := <-subB.Events():
		t.Fatalf("subB should not receive user-a event, got %+v", got)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestHubEvictsOldestOverPerUserCap(t *testing.T) {
	hub := NewHub(context.Background())
	defer hub.Close()

	subs := make([]*Subscription, 0, maxSubscribersPerUser+1)
	for i := 0; i < maxSubscribersPerUser+1; i++ {
		subs = append(subs, hub.Subscribe("user-a"))
	}
	defer func() {
		for _, s := range subs {
			s.Close()
		}
	}()

	select {
	case <-subs[0].Done():
	default:
		t.Fatal("expected oldest subscription to be evicted when per-user cap is exceeded")
	}

	select {
	case <-subs[len(subs)-1].Done():
		t.Fatal("newest subscription should remain active")
	default:
	}
}

func TestHubCloseOnContextCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	hub := NewHub(ctx)
	sub := hub.Subscribe("user-a")

	cancel()
	select {
	case <-sub.Done():
	case <-time.After(time.Second):
		t.Fatal("expected subscription Done channel to close on context cancel")
	}
}
