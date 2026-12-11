package security

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"sync/atomic"
	"testing"
	"time"
)

func TestCrowdSecBouncerStreamSyncAndDelta(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "secret-bouncer-key" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.URL.Path != "/v1/decisions/stream" {
			http.NotFound(w, r)
			return
		}
		n := calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("startup") == "true" {
			_ = json.NewEncoder(w).Encode(crowdsecStreamResponse{
				New: []crowdsecDecision{
					{ID: 1, Type: "ban", Scope: "Ip", Value: "203.0.113.42", Duration: "1h"},
					{ID: 2, Type: "ban", Scope: "Range", Value: "198.51.100.0/24", Duration: "1h"},
					{ID: 3, Type: "ban", Scope: "Ip", Value: "2001:db8::99", Duration: "1h"},
					// Should be ignored: simulated, captcha, loopback, overly broad /0.
					{ID: 4, Type: "ban", Scope: "Ip", Value: "203.0.113.77", Duration: "1h", Simulated: true},
					{ID: 5, Type: "captcha", Scope: "Ip", Value: "203.0.113.78", Duration: "1h"},
					{ID: 6, Type: "ban", Scope: "Ip", Value: "127.0.0.1", Duration: "1h"},
					{ID: 7, Type: "ban", Scope: "Range", Value: "0.0.0.0/0", Duration: "1h"},
				},
			})
			return
		}
		if n == 2 {
			_ = json.NewEncoder(w).Encode(crowdsecStreamResponse{
				Deleted: []crowdsecDecision{
					{ID: 1, Type: "ban", Scope: "Ip", Value: "203.0.113.42"},
				},
				New: []crowdsecDecision{
					{ID: 8, Type: "ban", Scope: "Ip", Value: "192.0.2.50", Duration: "30m"},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(crowdsecStreamResponse{})
	}))
	defer srv.Close()

	bouncer := NewCrowdSecBouncer(t.Context(), "test", nil)
	defer bouncer.Close()

	cfg := CrowdSecConfig{
		Enabled: true,
		URL:     srv.URL,
		APIKey:  "secret-bouncer-key",
	}
	bouncer.dataMu.Lock()
	bouncer.enabled = true
	bouncer.dataMu.Unlock()

	// Initial startup sync.
	if err := bouncer.syncOnce(t.Context(), cfg, true); err != nil {
		t.Fatalf("startup syncOnce: %v", err)
	}
	st := bouncer.Status()
	if !st.Connected || st.BlockedIPs != 2 || st.BlockedRanges != 1 || st.BlockedTotal != 3 {
		t.Fatalf("unexpected status after startup sync: %+v", st)
	}
	if !bouncer.IsBlocked(netip.MustParseAddr("203.0.113.42")) {
		t.Fatal("expected IPv4 ban to match")
	}
	if !bouncer.IsBlocked(netip.MustParseAddr("198.51.100.123")) {
		t.Fatal("expected CIDR range ban to match")
	}
	if !bouncer.IsBlocked(netip.MustParseAddr("2001:db8::99")) {
		t.Fatal("expected IPv6 ban to match")
	}
	for _, allowed := range []string{"203.0.113.77", "203.0.113.78", "127.0.0.1", "8.8.8.8"} {
		if bouncer.IsBlocked(netip.MustParseAddr(allowed)) {
			t.Fatalf("expected %s to NOT be blocked", allowed)
		}
	}
	if hits := bouncer.Status().BlockedHits; hits != 3 {
		t.Fatalf("BlockedHits = %d, want 3", hits)
	}

	// Delta sync removes 203.0.113.42 and adds 192.0.2.50.
	if err := bouncer.syncOnce(t.Context(), cfg, false); err != nil {
		t.Fatalf("delta syncOnce: %v", err)
	}
	if bouncer.IsBlocked(netip.MustParseAddr("203.0.113.42")) {
		t.Fatal("expected deleted IP 203.0.113.42 to be unblocked")
	}
	if !bouncer.IsBlocked(netip.MustParseAddr("192.0.2.50")) {
		t.Fatal("expected newly added IP 192.0.2.50 to be blocked")
	}
}

func TestCrowdSecBouncerConfigureLifecycle(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(crowdsecStreamResponse{
			New: []crowdsecDecision{
				{ID: 1, Type: "ban", Scope: "Ip", Value: "203.0.113.9", Duration: "1h"},
			},
		})
	}))
	defer srv.Close()

	bouncer := NewCrowdSecBouncer(t.Context(), "test", nil)
	bouncer.pollInterval = 25 * time.Millisecond
	defer bouncer.Close()

	bouncer.Configure(CrowdSecConfig{Enabled: true, URL: srv.URL, APIKey: "k"})

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if bouncer.Status().Connected && bouncer.IsBlocked(netip.MustParseAddr("203.0.113.9")) {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if !bouncer.Status().Connected || !bouncer.IsBlocked(netip.MustParseAddr("203.0.113.9")) {
		t.Fatalf("expected live poller to sync decision, status=%+v", bouncer.Status())
	}

	// Disabling stops poller and clears decisions.
	bouncer.Configure(CrowdSecConfig{Enabled: false})
	if st := bouncer.Status(); st.Enabled || st.Connected || st.BlockedTotal != 0 {
		t.Fatalf("expected disabled status after Configure(false), got %+v", st)
	}
	if bouncer.IsBlocked(netip.MustParseAddr("203.0.113.9")) {
		t.Fatal("expected previously blocked IP to be allowed after disabling CrowdSec")
	}
}

func TestCrowdSecConnectionTestHelper(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "good-key" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if r.Method == http.MethodHead && r.URL.Path == "/v1/decisions/stream" {
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	if ok, msg := TestCrowdSecConnection(context.Background(), srv.URL, "good-key", "test"); !ok {
		t.Fatalf("expected good key to succeed, got msg=%q", msg)
	}
	if ok, _ := TestCrowdSecConnection(context.Background(), srv.URL, "bad-key", "test"); ok {
		t.Fatal("expected bad key to fail")
	}
	if ok, _ := TestCrowdSecConnection(context.Background(), "ftp://invalid", "good-key", "test"); ok {
		t.Fatal("expected non-http URL to fail")
	}

	// Verify 405 HEAD fallback to GET /v1/decisions?ip=127.0.0.1.
	fallbackSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/v1/decisions" && r.Header.Get("X-Api-Key") == "good-key" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("null"))
			return
		}
		w.WriteHeader(http.StatusForbidden)
	}))
	defer fallbackSrv.Close()

	if ok, msg := TestCrowdSecConnection(context.Background(), fallbackSrv.URL, "good-key", "test"); !ok {
		t.Fatalf("expected 405 HEAD fallback to succeed, got msg=%q", msg)
	}
}
