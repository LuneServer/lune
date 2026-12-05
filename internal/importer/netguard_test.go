package importer

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCheckImportIP(t *testing.T) {
	cases := []struct {
		ip            string
		allowLoopback bool
		wantBlocked   bool
	}{
		{"192.168.1.20", false, false},
		{"10.0.0.5", false, false},
		{"8.8.8.8", false, false},
		{"169.254.169.254", false, true},
		{"fe80::1", false, true},
		{"0.0.0.0", false, true},
		{"::", false, true},
		{"224.0.0.1", false, true},
		{"127.0.0.1", false, true},
		{"::1", false, true},
		{"::ffff:127.0.0.1", false, true},
		{"127.0.0.1", true, false},
		{"169.254.169.254", true, true},
	}
	for _, tc := range cases {
		err := checkImportIP(net.ParseIP(tc.ip), tc.allowLoopback)
		if blocked := errors.Is(err, ErrAddressNotAllowed); blocked != tc.wantBlocked {
			t.Errorf("checkImportIP(%s, loopback=%v) blocked=%v, want %v", tc.ip, tc.allowLoopback, blocked, tc.wantBlocked)
		}
	}
}

func TestGuardedClientBlocksLoopbackAndRedirects(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect" {
			http.Redirect(w, r, "/elsewhere", http.StatusFound)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer target.Close()

	svc := NewService(nil, nil)

	// Non-admin: loopback refused before any connection, reported as invalid input.
	_, err := svc.TestConnection(context.Background(), TestConnectionRequest{Source: SourcePlex, ServerURL: target.URL, Token: "x"})
	if !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected loopback to be refused as invalid input, got %v", err)
	}

	// Admin: loopback allowed; redirects are not followed.
	ctx := WithLoopbackAllowed(context.Background())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, target.URL+"/redirect", nil)
	resp, err := svc.client.Do(req)
	if err != nil {
		t.Fatalf("admin request to loopback: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusFound {
		t.Fatalf("expected redirect not to be followed, got status %d", resp.StatusCode)
	}
}
