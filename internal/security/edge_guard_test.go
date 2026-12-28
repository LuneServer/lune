package security

import (
	"bytes"
	"compress/gzip"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestEdgeGuardRateLimitAndAutoBan(t *testing.T) {
	now := time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })

	ip := netip.MustParseAddr("203.0.113.10")
	// Public burst is 30; 31st immediate request should be rejected with 429.
	for i := 0; i < 30; i++ {
		ok, _, _ := guard.CheckRequest(ip, false, false)
		if !ok {
			t.Fatalf("expected request %d within burst to succeed", i+1)
		}
	}
	if ok, status, retry := guard.CheckRequest(ip, false, false); ok || status != http.StatusTooManyRequests || retry <= 0 {
		t.Fatalf("expected 429 after burst exhausted, got ok=%v status=%d retry=%v", ok, status, retry)
	}

	// Streams bypass rate limit when not banned.
	if ok, _, _ := guard.CheckRequest(ip, false, true); !ok {
		t.Fatalf("expected stream bypass to succeed when IP is not banned")
	}

	// Trigger auto-ban via abuse strikes (5 * 3 = 15).
	var bannedIP string
	guard.SetOnBan(func(bIP, reason string, dur time.Duration, permanent bool) {
		bannedIP = bIP
	})
	for i := 0; i < 5; i++ {
		guard.RecordAbuse("203.0.113.10", "invalid stream token", 3)
	}
	if bannedIP != "203.0.113.10" {
		t.Fatalf("expected onBan callback for 203.0.113.10, got %q", bannedIP)
	}
	if ok, status, _ := guard.CheckRequest(ip, true, true); ok || status != http.StatusTooManyRequests {
		t.Fatalf("expected banned IP to be blocked even on stream bypass, got ok=%v status=%d", ok, status)
	}
	if bans := guard.ListBans(); len(bans) != 1 || bans[0].IP != "203.0.113.10" {
		t.Fatalf("expected 1 active ban, got %+v", bans)
	}

	// Unban restores access.
	if !guard.UnbanIP("203.0.113.10") {
		t.Fatalf("expected UnbanIP to return true")
	}
	if ok, _, _ := guard.CheckRequest(ip, true, true); !ok {
		t.Fatalf("expected access restored after unban")
	}
}

func TestEdgeGuardAllowlistAndBlocklist(t *testing.T) {
	guard := NewEdgeGuard()
	allow := []netip.Prefix{netip.MustParsePrefix("198.51.100.0/24")}
	block := []netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")}
	guard.UpdateLists(allow, block)

	allowedIP := netip.MustParseAddr("198.51.100.42")
	for i := 0; i < 200; i++ {
		if ok, _, _ := guard.CheckRequest(allowedIP, false, false); !ok {
			t.Fatalf("allowlisted IP should never be rate-limited")
		}
	}

	blockedIP := netip.MustParseAddr("192.0.2.99")
	if ok, status, _ := guard.CheckRequest(blockedIP, true, true); ok || status != http.StatusForbidden {
		t.Fatalf("expected 403 for blocklisted IP, got ok=%v status=%d", ok, status)
	}
}

func TestCompressMiddlewareSkipsStreamsAndCompressesJSON(t *testing.T) {
	h := CompressMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/stream/") {
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = w.Write([]byte("raw-video-bytes"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"hello":"world","items":[1,2,3,4,5]}`))
	}))

	// JSON should be gzipped.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding for JSON, got %q", rec.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("failed to open gzip reader: %v", err)
	}
	body, _ := io.ReadAll(gr)
	_ = gr.Close()
	if !strings.Contains(string(body), `"hello":"world"`) {
		t.Fatalf("unexpected decompressed body: %q", string(body))
	}

	// Stream should NOT be gzipped.
	req2 := httptest.NewRequest(http.MethodGet, "/stream/direct/abc", nil)
	req2.Header.Set("Accept-Encoding", "gzip")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected no compression on /stream/, got %q", rec2.Header().Get("Content-Encoding"))
	}
	if rec2.Body.String() != "raw-video-bytes" {
		t.Fatalf("unexpected stream body: %q", rec2.Body.String())
	}
}

func TestEdgeGuardLoadBansAndUnbanCallback(t *testing.T) {
	now := time.Date(2026, 11, 25, 11, 0, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })

	future := now.Add(time.Hour)
	past := now.Add(-time.Minute)
	guard.LoadBans([]IPBan{
		{IP: "203.0.113.1", Reason: "permanent ban", BannedAt: now, Permanent: true},
		{IP: "203.0.113.2", Reason: "active temp", BannedAt: now, ExpiresAt: &future},
		{IP: "203.0.113.3", Reason: "expired temp", BannedAt: past, ExpiresAt: &past},
	})

	if ok, status, _ := guard.CheckRequest(netip.MustParseAddr("203.0.113.1"), true, true); ok || status != http.StatusForbidden {
		t.Fatalf("expected permanent loaded ban to return 403, got ok=%v status=%d", ok, status)
	}
	if ok, status, _ := guard.CheckRequest(netip.MustParseAddr("203.0.113.2"), true, true); ok || status != http.StatusTooManyRequests {
		t.Fatalf("expected active temp loaded ban to return 429, got ok=%v status=%d", ok, status)
	}
	if ok, _, _ := guard.CheckRequest(netip.MustParseAddr("203.0.113.3"), true, true); !ok {
		t.Fatalf("expected expired ban to be ignored on load")
	}

	var unbanned string
	guard.SetOnUnban(func(ip string) { unbanned = ip })
	guard.UnbanIP("203.0.113.1")
	if unbanned != "203.0.113.1" {
		t.Fatalf("expected onUnban callback for 203.0.113.1, got %q", unbanned)
	}
}

type stubExternalBlocker struct {
	blocked netip.Addr
}

func (s stubExternalBlocker) IsBlocked(addr netip.Addr) bool {
	return addr.Unmap() == s.blocked
}

func TestEdgeGuardAssetRateLimitAndProbingStrikes(t *testing.T) {
	now := time.Date(2026, 12, 11, 15, 0, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })
	resolver := NewClientIPResolver(nil)

	mw := EdgeGuardMiddleware(guard, resolver, nil, nil)
	h := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/assets/missing.js" {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))

	// Repeated unauthenticated 404s under /assets/ accrue probing strikes and trigger auto-ban.
	banned := false
	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodGet, "/assets/missing.js", nil)
		req.RemoteAddr = "203.0.113.88:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			banned = true
			break
		}
	}
	if !banned {
		t.Fatal("expected unauthenticated /assets/ 404 probing to trigger auto-ban")
	}

	// Unauthenticated /assets/ requests are also bounded by the anonymous burst (30).
	limited := false
	for i := 0; i < 35; i++ {
		req := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
		req.RemoteAddr = "203.0.113.89:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("expected unauthenticated /assets/ burst to be rate limited")
	}
}

func TestEdgeGuardEvictsSoonestTempBanWhenShardFull(t *testing.T) {
	now := time.Date(2026, 12, 11, 15, 0, 0, 0, time.UTC)
	entries := make(map[string]*ipEntry, guardMaxPerShard)
	entries["perm"] = &ipEntry{permanent: true, lastSeen: now}
	entries["soonest"] = &ipEntry{bannedTill: now.Add(2 * time.Minute), lastSeen: now}
	entries["later"] = &ipEntry{bannedTill: now.Add(30 * time.Minute), lastSeen: now}

	evictOldestEntryLocked(entries, now)

	if _, ok := entries["soonest"]; ok {
		t.Fatal("expected soonest-expiring temporary ban to be evicted when all slots are banned")
	}
	if _, ok := entries["perm"]; !ok {
		t.Fatal("permanent ban must be preserved during fallback eviction")
	}
	if _, ok := entries["later"]; !ok {
		t.Fatal("later-expiring ban should remain when an earlier temporary ban existed")
	}
}

func TestEdgeGuardPreTLSBlockAndExternalBlocker(t *testing.T) {
	guard := NewEdgeGuard()
	guard.UpdateLists(
		[]netip.Prefix{netip.MustParsePrefix("198.51.100.10/32")},
		[]netip.Prefix{netip.MustParsePrefix("192.0.2.0/24")},
	)
	guard.SetExternalBlocker(stubExternalBlocker{blocked: netip.MustParseAddr("203.0.113.55")})

	if !guard.IsPreTLSBlocked(netip.MustParseAddr("192.0.2.5")) {
		t.Fatal("expected manually blocklisted IP to be pre-TLS blocked")
	}
	if !guard.IsPreTLSBlocked(netip.MustParseAddr("203.0.113.55")) {
		t.Fatal("expected externally blocked IP to be pre-TLS blocked")
	}
	if guard.IsPreTLSBlocked(netip.MustParseAddr("127.0.0.1")) {
		t.Fatal("loopback must never be pre-TLS blocked")
	}

	// Allowlist overrides external blocker.
	guard.SetExternalBlocker(stubExternalBlocker{blocked: netip.MustParseAddr("198.51.100.10")})
	if guard.IsPreTLSBlocked(netip.MustParseAddr("198.51.100.10")) {
		t.Fatal("allowlisted IP must not be blocked by external blocker")
	}
	if blocked, _, _ := guard.IsBlocked(netip.MustParseAddr("198.51.100.10")); blocked {
		t.Fatal("allowlisted IP must not be rejected by IsBlocked")
	}
}

func TestEdgeGuardStaleStreamSessionDoesNotAccrueStrikes(t *testing.T) {
	now := time.Date(2026, 12, 11, 15, 0, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })
	resolver := NewClientIPResolver(nil)

	mw := EdgeGuardMiddleware(guard, resolver, nil, nil)
	h := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stream/stale/master.m3u8":
			// Validly signed token whose session was replaced by another tab.
			MarkStaleStreamSession(r)
			http.Error(w, "stream session is no longer active", http.StatusUnauthorized)
		default:
			http.Error(w, "invalid or expired stream token", http.StatusUnauthorized)
		}
	}))

	// A stale player retrying many times must never get the IP banned.
	for i := 0; i < 50; i++ {
		req := httptest.NewRequest(http.MethodGet, "/stream/stale/master.m3u8", nil)
		req.RemoteAddr = "203.0.113.90:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("request %d: got %d, want 401 (stale session must not trigger a ban)", i, rec.Code)
		}
	}

	// Forged tokens (not marked stale) still accrue strikes and trigger an auto-ban.
	banned := false
	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodGet, "/stream/forged/master.m3u8", nil)
		req.RemoteAddr = "203.0.113.91:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			banned = true
			break
		}
	}
	if !banned {
		t.Fatal("expected forged stream tokens to still trigger auto-ban")
	}
}

// Loading the sign-in page spends most of the anonymous allowance. Signing in must give the session
// its own full allowance at once, or the first page of posters is refused.
func TestEdgeGuardSignInStartsWithFullSessionAllowance(t *testing.T) {
	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })
	h := EdgeGuardMiddleware(guard, NewClientIPResolver(nil), nil, func(r *http.Request) bool {
		return r.Header.Get("X-Test-Session") == "valid"
	})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
	// send returns how many of n immediate requests were allowed.
	send := func(n int, signedIn bool) (allowed int) {
		for range n {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/items/a/artwork/poster", nil)
			req.RemoteAddr = "203.0.113.70:12345"
			if signedIn {
				req.Header.Set("X-Test-Session", "valid")
			} else {
				// Sending credentials that don't resolve to a session earns nothing.
				req.Header.Set("Authorization", "Bearer made-up")
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code == http.StatusOK {
				allowed++
			}
		}
		return allowed
	}

	if got := send(40, false); got != 30 {
		t.Fatalf("anonymous burst allowed %d requests, want 30", got)
	}
	if got := send(200, true); got != 150 {
		t.Fatalf("signed-in burst after an anonymous one allowed %d requests, want 150", got)
	}
	if got := send(5, false); got != 0 {
		t.Fatalf("signing in handed %d extra requests to anonymous callers, want 0", got)
	}

	// Each allowance refills at its own rate, and neither spends nor caps the other.
	now = now.Add(time.Second)
	if got := send(40, false); got != 15 {
		t.Fatalf("anonymous refill allowed %d requests after 1s, want 15", got)
	}
	if got := send(100, true); got != 60 {
		t.Fatalf("signed-in refill allowed %d requests after 1s, want 60", got)
	}

	// Another visitor behind the same address must not shrink the signed-in allowance.
	now = now.Add(time.Minute)
	if got := send(1, false); got != 1 {
		t.Fatalf("anonymous request after a minute was refused")
	}
	if got := send(200, true); got != 150 {
		t.Fatalf("signed-in burst after another visitor's request allowed %d requests, want 150", got)
	}
	if got := send(40, false); got != 29 {
		t.Fatalf("anonymous burst allowed %d more requests, want 29", got)
	}
}

// A ban covers the address, whichever allowance the request would have used.
func TestEdgeGuardBanAppliesToBothAllowances(t *testing.T) {
	guard := NewEdgeGuard()
	ip := netip.MustParseAddr("203.0.113.71")
	if err := guard.BanIP(ip.String(), "test", time.Hour); err != nil {
		t.Fatal(err)
	}
	for _, signedIn := range []bool{false, true} {
		if ok, status, _ := guard.CheckRequest(ip, signedIn, false); ok || status != http.StatusTooManyRequests {
			t.Fatalf("signedIn=%v: got ok=%v status=%d, want a 429 ban", signedIn, ok, status)
		}
	}
	guard.UnbanIP(ip.String())
	for _, signedIn := range []bool{false, true} {
		if ok, _, _ := guard.CheckRequest(ip, signedIn, false); !ok {
			t.Fatalf("signedIn=%v: refused after the ban was lifted", signedIn)
		}
	}
}

func TestEdgeGuardExpiredSessionDoesNotAccrueStrikes(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 40, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })
	resolver := NewClientIPResolver(nil)

	mw := EdgeGuardMiddleware(guard, resolver, nil, nil)
	h := mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/missing" {
			http.NotFound(w, r)
			return
		}
		http.Error(w, "authentication required", http.StatusUnauthorized)
	}))

	// (a) A burst of 401s marked with WithExpiredSession up to expiredSessionGraceLimit (50)
	// must never accrue strikes or ban the IP.
	for i := 0; i < expiredSessionGraceLimit; i++ {
		if i > 0 && i%20 == 0 {
			now = now.Add(2 * time.Second) // stay within public token bucket while inside strikeWindow
		}
		req := httptest.NewRequest(http.MethodGet, "/api/v1/libraries", nil)
		req = req.WithContext(WithExpiredSession(req.Context()))
		req.RemoteAddr = "192.168.0.198:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expired session request %d: got %d, want 401", i, rec.Code)
		}
	}
	if blocked, _, _ := guard.IsBlocked(netip.MustParseAddr("192.168.0.198")); blocked {
		t.Fatal("IP within expired-session 401 grace budget was unexpectedly banned")
	}

	// (b) Sustained replay of a dead token past the grace budget resumes accruing strikes and bans at 15.
	now = now.Add(2 * time.Second)
	for i := 0; i < strikeBanLimit; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/libraries", nil)
		req = req.WithContext(WithExpiredSession(req.Context()))
		req.RemoteAddr = "192.168.0.198:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("post-grace replay %d: got %d, want 401 before ban", i, rec.Code)
		}
	}
	if blocked, status, _ := guard.IsBlocked(netip.MustParseAddr("192.168.0.198")); !blocked || status != http.StatusTooManyRequests {
		t.Fatalf("expected IP to be banned after replaying expired session past grace budget, got blocked=%v status=%d", blocked, status)
	}

	// (c) Expired session + 404 probing is NEVER exempt and still bans after 15 strikes.
	banned404 := false
	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/missing", nil)
		req = req.WithContext(WithExpiredSession(req.Context()))
		req.RemoteAddr = "192.168.0.200:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			banned404 = true
			break
		}
	}
	if !banned404 {
		t.Fatal("expected expired session + /api/ 404 probing to still trigger auto-ban")
	}

	// (d) Unmarked (unknown/forged/missing) credentials still accrue strikes immediately and ban at 15.
	banned := false
	for i := 0; i < 20; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/libraries", nil)
		req.RemoteAddr = "192.168.0.199:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code == http.StatusTooManyRequests {
			banned = true
			break
		}
	}
	if !banned {
		t.Fatal("expected unmarked unauthenticated /api/ 401s to trigger auto-ban")
	}
}

func TestEdgeGuardNoDuplicateBanLogWhenOnBanRegistered(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 40, 0, 0, time.UTC)

	run := func(withCallback bool) int {
		var buf bytes.Buffer
		logger := slog.New(slog.NewJSONHandler(&buf, &slog.HandlerOptions{Level: slog.LevelWarn}))
		guard := NewEdgeGuardWithClock(func() time.Time { return now })
		if withCallback {
			guard.SetOnBan(func(ip, reason string, dur time.Duration, permanent bool) {
				logger.Warn("security.ip_banned", "ip", ip, "reason", reason, "duration", dur.String(), "permanent", permanent)
			})
		}
		h := EdgeGuardMiddleware(guard, NewClientIPResolver(nil), logger, nil)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "authentication required", http.StatusUnauthorized)
		}))
		for i := 0; i < strikeBanLimit; i++ {
			req := httptest.NewRequest(http.MethodGet, "/api/v1/libraries", nil)
			req.RemoteAddr = "203.0.113.95:12345"
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
		}
		return strings.Count(buf.String(), `"security.ip_banned"`)
	}

	if got := run(true); got != 1 {
		t.Fatalf("with onBan callback: logged security.ip_banned %d times, want 1", got)
	}
	if got := run(false); got != 1 {
		t.Fatalf("without onBan callback: logged security.ip_banned %d times, want 1", got)
	}
}

func TestEdgeBanMiddlewareHTMLVsJSON429(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 40, 0, 0, time.UTC)
	guard := NewEdgeGuardWithClock(func() time.Time { return now })
	if err := guard.BanIP("192.168.0.198", "unauthenticated api probing", 15*time.Minute); err != nil {
		t.Fatal(err)
	}
	h := EdgeBanMiddleware(guard, NewClientIPResolver(nil))(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	// Browser HTML navigation gets a generic, unbranded HTML 429 page.
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "192.168.0.198:5000"
	req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("HTML nav status = %d, want 429", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Fatalf("HTML nav Content-Type = %q, want text/html", ct)
	}
	if rec.Header().Get("Retry-After") != "900" {
		t.Fatalf("HTML nav Retry-After = %q, want 900", rec.Header().Get("Retry-After"))
	}
	body := rec.Body.String()
	if !strings.Contains(body, "Too many requests") || !strings.Contains(body, "15 minutes") || !strings.Contains(body, "noindex,nofollow") {
		t.Fatalf("unexpected HTML 429 body: %s", body)
	}
	if strings.Contains(strings.ToLower(body), "lune") {
		t.Fatalf("HTML 429 body must remain unbranded, got: %s", body)
	}

	// HEAD navigation sends HTML headers with an empty body.
	headReq := httptest.NewRequest(http.MethodHead, "/", nil)
	headReq.RemoteAddr = "192.168.0.198:5000"
	headReq.Header.Set("Accept", "text/html")
	headRec := httptest.NewRecorder()
	h.ServeHTTP(headRec, headReq)
	if headRec.Code != http.StatusTooManyRequests || headRec.Body.Len() != 0 {
		t.Fatalf("HEAD nav: status=%d bodyLen=%d, want 429 with empty body", headRec.Code, headRec.Body.Len())
	}

	// API requests (including bare /api) always get JSON, even when Accept mentions text/html.
	for _, apiPath := range []string{"/api", "/api/v1/libraries"} {
		apiReq := httptest.NewRequest(http.MethodGet, apiPath, nil)
		apiReq.RemoteAddr = "192.168.0.198:5000"
		apiReq.Header.Set("Accept", "text/html,application/json")
		apiRec := httptest.NewRecorder()
		h.ServeHTTP(apiRec, apiReq)
		if apiRec.Code != http.StatusTooManyRequests {
			t.Fatalf("API req %s status = %d, want 429", apiPath, apiRec.Code)
		}
		if ct := apiRec.Header().Get("Content-Type"); ct != "application/json" {
			t.Fatalf("API req %s Content-Type = %q, want application/json", apiPath, ct)
		}
		if !strings.Contains(apiRec.Body.String(), `"rate limit exceeded"`) {
			t.Fatalf("API req %s body = %q", apiPath, apiRec.Body.String())
		}
	}

	// Non-HTML navigation (Accept: application/json) gets JSON.
	jsonReq := httptest.NewRequest(http.MethodGet, "/", nil)
	jsonReq.RemoteAddr = "192.168.0.198:5000"
	jsonReq.Header.Set("Accept", "application/json")
	jsonRec := httptest.NewRecorder()
	h.ServeHTTP(jsonRec, jsonReq)
	if ct := jsonRec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("non-HTML req Content-Type = %q, want application/json", ct)
	}
}
