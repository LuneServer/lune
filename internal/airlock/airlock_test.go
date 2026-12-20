package airlock

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func testSecret() []byte {
	return []byte("0123456789abcdef0123456789abcdef")
}

func TestAirlockZeroThirdPartyDeps(t *testing.T) {
	cmd := exec.Command("go", "list", "-f", "{{range .Deps}}{{.}}\n{{end}}", "github.com/LuneServer/lune/cmd/lune-airlock")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go list failed: %v\n%s", err, out)
	}
	for _, dep := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		dep = strings.TrimSpace(dep)
		if dep == "" || dep == "github.com/LuneServer/lune/internal/airlock" {
			continue
		}
		first, _, _ := strings.Cut(dep, "/")
		if strings.Contains(first, ".") {
			t.Fatalf("cmd/lune-airlock imported non-stdlib dependency %q", dep)
		}
	}
}

func TestKnockPreviewSafeAndSingleUse(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	var mu sync.Mutex
	var events []Event
	eng, err := NewEngine(Options{
		StatePath: filepath.Join(t.TempDir(), "state.json"),
		Secret:    sec,
		Now:       func() time.Time { return now },
		OnEvent:   func(ev Event) { mu.Lock(); events = append(events, ev); mu.Unlock() },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}

	var gotStamp ForwardStamp
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		st, ok := VerifyForwardStamp(sec, r.Method, r.URL.Path, r.Header.Get(HeaderAirlockStamp), now)
		if !ok {
			t.Errorf("upstream received invalid forward stamp")
		}
		gotStamp = st
		w.WriteHeader(http.StatusOK)
	})
	h := eng.Handler(upstream)

	tok, err := SignKnock(sec, KnockClaims{
		Kind:      "invite",
		Label:     "Alice Phone",
		UserID:    "u1",
		Username:  "alice",
		Redirect:  "/invite/abc123",
		MaxUses:   1,
		ExpiresAt: now.Add(time.Hour),
	})
	if err != nil {
		t.Fatalf("SignKnock: %v", err)
	}

	// Link previewers (GET/HEAD) must not burn the token.
	for i := 0; i < 4; i++ {
		req := httptest.NewRequest(http.MethodGet, "/_airlock/knock/"+tok, nil)
		req.RemoteAddr = "203.0.113.10:1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Confirm access") {
			t.Fatalf("GET #%d expected 200 confirm HTML, got %d", i, rec.Code)
		}
		if strings.Contains(rec.Body.String(), "Open in your main browser first") {
			t.Fatalf("regular browser should not see in-app browser warning")
		}
		if rec.Header().Get("X-Frame-Options") != "DENY" || rec.Header().Get("Content-Security-Policy") == "" {
			t.Fatalf("missing security headers on knock HTML")
		}
	}

	// In-app browser (WhatsApp / Instagram) gets explicit open-in-browser warning without burning token.
	waReq := httptest.NewRequest(http.MethodGet, "/_airlock/knock/"+tok, nil)
	waReq.RemoteAddr = "203.0.113.10:1234"
	waReq.Header.Set("User-Agent", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Instagram 310.0.0")
	waRec := httptest.NewRecorder()
	h.ServeHTTP(waRec, waReq)
	if waRec.Code != http.StatusOK || !strings.Contains(waRec.Body.String(), "Open in your main browser first") {
		t.Fatalf("expected in-app browser warning for Instagram WebView, got %d", waRec.Code)
	}

	// Cross-site POST rejected without burning token.
	csReq := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok, nil)
	csReq.RemoteAddr = "203.0.113.10:1234"
	csReq.Header.Set("Sec-Fetch-Site", "cross-site")
	csRec := httptest.NewRecorder()
	h.ServeHTTP(csRec, csReq)
	if csRec.Code != http.StatusNotFound {
		t.Fatalf("cross-site POST expected 404, got %d", csRec.Code)
	}

	// Legitimate POST admits browser and burns single-use token.
	postReq := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok, nil)
	postReq.RemoteAddr = "203.0.113.10:1234"
	postReq.Header.Set("Sec-Fetch-Site", "same-origin")
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusSeeOther || postRec.Header().Get("Location") != "/invite/abc123" {
		t.Fatalf("POST expected 303 /invite/abc123, got %d loc=%q", postRec.Code, postRec.Header().Get("Location"))
	}
	cookies := postRec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != CookieNamePlain || !cookies[0].HttpOnly {
		t.Fatalf("unexpected cookies: %+v", cookies)
	}

	// Replay POST must fail 404.
	replay := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok, nil)
	replay.RemoteAddr = "203.0.113.10:1234"
	replayRec := httptest.NewRecorder()
	h.ServeHTTP(replayRec, replay)
	if replayRec.Code != http.StatusNotFound {
		t.Fatalf("replayed knock expected 404, got %d", replayRec.Code)
	}

	// Admitted request succeeds with verified stamp.
	apiReq := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	apiReq.RemoteAddr = "203.0.113.10:4444"
	apiReq.AddCookie(cookies[0])
	apiRec := httptest.NewRecorder()
	h.ServeHTTP(apiRec, apiReq)
	if apiRec.Code != http.StatusOK {
		t.Fatalf("admitted request expected 200, got %d", apiRec.Code)
	}
	if gotStamp.ClientIP != "203.0.113.10" || gotStamp.DeviceID == "" || gotStamp.Proto != "http" {
		t.Fatalf("unexpected forward stamp: %+v", gotStamp)
	}

	// Open redirect sanitized to "/".
	if SafeRedirectPath("//evil.com") != "/" || SafeRedirectPath("https://evil.com") != "/" || SafeRedirectPath("/ok?a=1") != "/ok?a=1" {
		t.Fatalf("SafeRedirectPath failed")
	}
}

func TestPairFlowAndPerIPLockout(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	eng, err := NewEngine(Options{
		Secret:            sec,
		MaxDevicesPerUser: 1,
		Now:               func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))

	// Strict stealth: bare GET /_airlock/pair and invalid /_airlock/pair/{code} always return 404.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/_airlock/pair", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("bare GET /_airlock/pair expected 404, got %d", rec.Code)
	}
	badCodeRec := httptest.NewRecorder()
	h.ServeHTTP(badCodeRec, httptest.NewRequest(http.MethodGet, "/_airlock/pair/ZZZZ-9999", nil))
	if badCodeRec.Code != http.StatusNotFound {
		t.Fatalf("invalid GET /_airlock/pair/{code} expected 404, got %d", badCodeRec.Code)
	}

	// Open pair window; bare GET /_airlock/pair STILL returns 404, while GET /_airlock/pair/{validCode} returns 200 confirm HTML.
	win, err := eng.OpenPair(OpenPairRequest{UserID: "u1", Username: "mom", Label: "TV"})
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	still404 := httptest.NewRecorder()
	h.ServeHTTP(still404, httptest.NewRequest(http.MethodGet, "/_airlock/pair", nil))
	if still404.Code != http.StatusNotFound {
		t.Fatalf("bare GET /_airlock/pair with open window must still return 404, got %d", still404.Code)
	}
	validGet := httptest.NewRecorder()
	h.ServeHTTP(validGet, httptest.NewRequest(http.MethodGet, win.PairPath, nil))
	if validGet.Code != http.StatusOK || !strings.Contains(validGet.Body.String(), "Confirm browser access") {
		t.Fatalf("GET %s expected 200 confirm HTML, got %d", win.PairPath, validGet.Code)
	}
	for i := 0; i < 10; i++ {
		req := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"AAAA-BBBB"}`))
		req.Header.Set("Content-Type", "application/json")
		req.RemoteAddr = "198.51.100.2:1111"
		r := httptest.NewRecorder()
		h.ServeHTTP(r, req)
		if r.Code != http.StatusNotFound {
			t.Fatalf("wrong guess #%d expected 404, got %d", i, r.Code)
		}
	}
	// Locked-out attacker IP cannot redeem even the right code (uniform 404).
	lockedReq := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`"}`))
	lockedReq.Header.Set("Content-Type", "application/json")
	lockedReq.RemoteAddr = "198.51.100.2:1112"
	lockedRec := httptest.NewRecorder()
	h.ServeHTTP(lockedRec, lockedReq)
	if lockedRec.Code != http.StatusNotFound {
		t.Fatalf("locked-out attacker IP expected 404, got %d", lockedRec.Code)
	}

	// Legitimate family IP still pairs cleanly using the original code!
	okReq := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+strings.ToLower(win.Code)+`","device_name":"Samsung TV"}`))
	okReq.Header.Set("Content-Type", "application/json")
	okReq.RemoteAddr = "198.51.100.4:1111"
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusCreated {
		t.Fatalf("JSON pair expected 201, got %d: %s", okRec.Code, okRec.Body.String())
	}
	var paired struct {
		DeviceID    string `json:"device_id"`
		DeviceToken string `json:"device_token"`
		Pending     bool   `json:"pending"`
	}
	if err := json.Unmarshal(okRec.Body.Bytes(), &paired); err != nil || paired.DeviceToken == "" || paired.Pending {
		t.Fatalf("unexpected pair payload: %s", okRec.Body.String())
	}

	// Token works via header.
	apiReq := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	apiReq.Header.Set(HeaderAirlockToken, paired.DeviceToken)
	apiReq.RemoteAddr = "198.51.100.4:2222"
	apiRec := httptest.NewRecorder()
	h.ServeHTTP(apiRec, apiReq)
	if apiRec.Code != http.StatusOK {
		t.Fatalf("paired TV expected 200, got %d", apiRec.Code)
	}

	// Device cap enforced.
	if _, err := eng.OpenPair(OpenPairRequest{UserID: "u1"}); err != ErrDeviceLimitReached {
		t.Fatalf("expected ErrDeviceLimitReached, got %v", err)
	}
}

func TestRequireAdminApprovalFlow(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	eng, err := NewEngine(Options{
		Secret:               testSecret(),
		RequireAdminApproval: true,
		Now:                  func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))

	// Self-service pairing starts pending.
	win, err := eng.OpenPair(OpenPairRequest{UserID: "u1", AdminApproved: false})
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`","device_name":"iPad"}`))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "198.51.100.9:1111"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var paired struct {
		DeviceID    string `json:"device_id"`
		DeviceToken string `json:"device_token"`
		Pending     bool   `json:"pending"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &paired)
	if !paired.Pending {
		t.Fatalf("expected device to start pending")
	}

	// Pending app device gets explicit 403 pending_approval JSON (so TV app can show "Waiting for approval"),
	// while an unadmitted stranger still gets stealth 404.
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	req2.Header.Set(HeaderAirlockToken, paired.DeviceToken)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden || !strings.Contains(rec2.Body.String(), "pending_approval") {
		t.Fatalf("pending app device expected 403 pending_approval, got %d %s", rec2.Code, rec2.Body.String())
	}
	strangerRec := httptest.NewRecorder()
	h.ServeHTTP(strangerRec, httptest.NewRequest(http.MethodGet, "/api/v1/items", nil))
	if strangerRec.Code != http.StatusNotFound {
		t.Fatalf("stranger expected 404, got %d", strangerRec.Code)
	}

	// Browser form pairing via /_airlock/pair/{code} when pending serves 202 "Waiting for admin approval" HTML.
	winB, _ := eng.OpenPair(OpenPairRequest{UserID: "u2", AdminApproved: false})
	bForm := url.Values{"device_name": {"Safari"}}
	bReq := httptest.NewRequest(http.MethodPost, winB.PairPath, strings.NewReader(bForm.Encode()))
	bReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	bReq.RemoteAddr = "198.51.100.10:1111"
	bRec := httptest.NewRecorder()
	h.ServeHTTP(bRec, bReq)
	if bRec.Code != http.StatusAccepted || !strings.Contains(bRec.Body.String(), "Waiting for admin approval") {
		t.Fatalf("pending browser pair expected 202 waiting HTML, got %d", bRec.Code)
	}

	// Admin approval unblocks immediately.
	if err := eng.ApproveDevice(paired.DeviceID); err != nil {
		t.Fatalf("ApproveDevice: %v", err)
	}
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	req3.Header.Set(HeaderAirlockToken, paired.DeviceToken)
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("approved device expected 200, got %d", rec3.Code)
	}
}

func TestStreamPassAndInstantRevocation(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	eng, err := NewEngine(Options{Secret: sec, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	var gotPath, gotQuery string
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotQuery = r.URL.Path, r.URL.RawQuery
		w.WriteHeader(http.StatusOK)
	}))

	// Pair a device first.
	win, _ := eng.OpenPair(OpenPairRequest{UserID: "u1"})
	pr := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`"}`))
	pr.Header.Set("Content-Type", "application/json")
	prRec := httptest.NewRecorder()
	h.ServeHTTP(prRec, pr)
	var paired struct {
		DeviceID string `json:"device_id"`
	}
	_ = json.Unmarshal(prRec.Body.Bytes(), &paired)

	wrapped := WrapStreamURL(sec, paired.DeviceID, "/stream/direct/tok_abc123?download=1", now.Add(time.Hour))
	if !strings.HasPrefix(wrapped, "/_airlock/s/") {
		t.Fatalf("expected wrapped URL, got %q", wrapped)
	}

	// Stream pass works without cookie/header.
	sReq := httptest.NewRequest(http.MethodGet, wrapped, nil)
	sReq.RemoteAddr = "198.51.100.8:3333"
	sRec := httptest.NewRecorder()
	h.ServeHTTP(sRec, sReq)
	if sRec.Code != http.StatusOK || gotPath != "/stream/direct/tok_abc123" || gotQuery != "download=1" {
		t.Fatalf("stream pass failed: code=%d path=%q query=%q", sRec.Code, gotPath, gotQuery)
	}
	if sRec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("missing Referrer-Policy: no-referrer")
	}

	// HLS relative segment resolves under same stream token and passes.
	hlsWrapped := WrapStreamURL(sec, paired.DeviceID, "/stream/hls/hls_tok999/master.m3u8", now.Add(time.Hour))
	segURL := strings.Replace(hlsWrapped, "master.m3u8", "seg_0001.m4s", 1)
	segRec := httptest.NewRecorder()
	h.ServeHTTP(segRec, httptest.NewRequest(http.MethodGet, segURL, nil))
	if segRec.Code != http.StatusOK || gotPath != "/stream/hls/hls_tok999/seg_0001.m4s" {
		t.Fatalf("HLS segment stream pass failed: code=%d path=%q", segRec.Code, gotPath)
	}

	// Swapped stream token is rejected.
	swapped := strings.Replace(hlsWrapped, "hls_tok999", "other_tok", 1)
	swapRec := httptest.NewRecorder()
	h.ServeHTTP(swapRec, httptest.NewRequest(http.MethodGet, swapped, nil))
	if swapRec.Code != http.StatusNotFound {
		t.Fatalf("swapped stream token expected 404, got %d", swapRec.Code)
	}

	// Revoking device immediately kills stream passes.
	if err := eng.RevokeDevice(paired.DeviceID, "stolen"); err != nil {
		t.Fatalf("RevokeDevice: %v", err)
	}
	revRec := httptest.NewRecorder()
	h.ServeHTTP(revRec, httptest.NewRequest(http.MethodGet, wrapped, nil))
	if revRec.Code != http.StatusNotFound {
		t.Fatalf("revoked device stream pass expected 404, got %d", revRec.Code)
	}
}

func TestAttackHardeningAndControlAPI(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	proxyPfx := netip.MustParsePrefix("172.18.0.2/32")
	stateFile := filepath.Join(t.TempDir(), "state.json")

	eng, err := NewEngine(Options{
		StatePath:        stateFile,
		Secret:           sec,
		ProxyPrefix:      &proxyPfx,
		BlockAdminRoutes: true,
		Now:              func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}

	var seenClientIP, seenProto string
	var seenForged string
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		st, _ := VerifyForwardStamp(sec, r.Method, r.URL.Path, r.Header.Get(HeaderAirlockStamp), now)
		seenClientIP, seenProto = st.ClientIP, st.Proto
		seenForged = r.Header.Get("X-Lune-Airlock-Evil")
		w.WriteHeader(http.StatusOK)
	}))

	// Unadmitted paths return stealth 404.
	for _, p := range []string{"/", "/api/v1/auth/login", "/api/v1/system/info", "/stream/direct/tok", "/_internal/airlock-event"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("unadmitted %s expected 404, got %d", p, rec.Code)
		}
	}

	// Admit via browser form POST on /_airlock/pair.
	win, _ := eng.OpenPair(OpenPairRequest{UserID: "u1"})
	form := url.Values{"code": {win.Code}, "device_name": {"Laptop"}}
	fReq := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(form.Encode()))
	fReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	fReq.RemoteAddr = "172.18.0.2:4444"
	fReq.Header.Set("X-Forwarded-For", "1.1.1.1, 198.51.100.55")
	fReq.Header.Set("X-Forwarded-Proto", "https")
	fRec := httptest.NewRecorder()
	h.ServeHTTP(fRec, fReq)
	if fRec.Code != http.StatusSeeOther {
		t.Fatalf("browser pair expected 303, got %d", fRec.Code)
	}
	cookies := fRec.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != CookieNameSecure || !cookies[0].Secure {
		t.Fatalf("expected __Host-lune_airlock Secure cookie, got %+v", cookies)
	}

	// Trusted proxy rightmost XFF honored; forged X-Lune-Airlock-* stripped.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	req.AddCookie(cookies[0])
	req.RemoteAddr = "172.18.0.2:5555"
	req.Header.Set("X-Forwarded-For", "8.8.8.8, 203.0.113.77")
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("X-Lune-Airlock-Evil", "pwned")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || seenClientIP != "203.0.113.77" || seenProto != "https" || seenForged != "" {
		t.Fatalf("trusted proxy check failed: code=%d ip=%q proto=%q forged=%q", rec.Code, seenClientIP, seenProto, seenForged)
	}

	// Untrusted peer cannot spoof XFF/XFP.
	spoof := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	spoof.AddCookie(cookies[0])
	spoof.RemoteAddr = "198.51.100.99:5555"
	spoof.Header.Set("X-Forwarded-For", "127.0.0.1")
	spoof.Header.Set("X-Forwarded-Proto", "https")
	spoofRec := httptest.NewRecorder()
	h.ServeHTTP(spoofRec, spoof)
	if seenClientIP != "198.51.100.99" || seenProto != "http" {
		t.Fatalf("untrusted XFF spoofed: ip=%q proto=%q", seenClientIP, seenProto)
	}

	// Admin routes and /_internal blocked even when admitted.
	for _, p := range []string{"/api/v1/admin/users", "/api/v1/setup", "/console", "/api/v1/items/../admin/users"} {
		aReq := httptest.NewRequest(http.MethodGet, p, nil)
		aReq.AddCookie(cookies[0])
		aRec := httptest.NewRecorder()
		h.ServeHTTP(aRec, aReq)
		if aRec.Code != http.StatusForbidden {
			t.Fatalf("admin path %s expected 403, got %d", p, aRec.Code)
		}
	}
	intReq := httptest.NewRequest(http.MethodPost, "/_internal/airlock-event", nil)
	intReq.AddCookie(cookies[0])
	intRec := httptest.NewRecorder()
	h.ServeHTTP(intRec, intReq)
	if intRec.Code != http.StatusNotFound {
		t.Fatalf("/_internal expected 404, got %d", intRec.Code)
	}

	// Control API rejects unsigned and accepts signed.
	ctrl := eng.ControlHandler()
	unauth := httptest.NewRecorder()
	ctrl.ServeHTTP(unauth, httptest.NewRequest(http.MethodGet, "/_airlock_ctrl/status", nil))
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("unsigned ctrl expected 401, got %d", unauth.Code)
	}
	signed := httptest.NewRequest(http.MethodGet, "/_airlock_ctrl/status", nil)
	signed.Header.Set(HeaderAirlockCtrl, SignControl(sec, http.MethodGet, "/_airlock_ctrl/status", now.Unix(), nil))
	sRec := httptest.NewRecorder()
	ctrl.ServeHTTP(sRec, signed)
	if sRec.Code != http.StatusOK {
		t.Fatalf("signed ctrl expected 200, got %d", sRec.Code)
	}

	// State persists across restart.
	eng2, err := NewEngine(Options{StatePath: stateFile, Secret: sec, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("reload NewEngine: %v", err)
	}
	if len(eng2.ListDevices("")) != 1 {
		t.Fatalf("expected 1 persisted device after reload, got %d", len(eng2.ListDevices("")))
	}
}

func TestSlidingCookieRefreshAndUserDeviceLifecycle(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	stateFile := filepath.Join(t.TempDir(), "state.json")
	eng, err := NewEngine(Options{
		StatePath: stateFile,
		Secret:    sec,
		Now:       func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))

	// Admit browser via knock without a user_id yet.
	tok, _ := SignKnock(sec, KnockClaims{Kind: "invite", Label: "Browser", ExpiresAt: now.Add(time.Hour)})
	post := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok, nil)
	post.RemoteAddr = "203.0.113.10:1000"
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, post)
	ck := postRec.Result().Cookies()[0]

	// Within 24h: no redundant Set-Cookie refresh.
	now = now.Add(12 * time.Hour)
	r1 := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	r1.AddCookie(ck)
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, r1)
	if rec1.Code != http.StatusOK || len(rec1.Result().Cookies()) != 0 {
		t.Fatalf("expected no refresh within 24h, code=%d cookies=%d", rec1.Code, len(rec1.Result().Cookies()))
	}

	// After 25h: cookie is refreshed with sliding 400-day expiry.
	now = now.Add(13 * time.Hour)
	r2 := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	r2.AddCookie(ck)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, r2)
	if rec2.Code != http.StatusOK || len(rec2.Result().Cookies()) != 1 {
		t.Fatalf("expected sliding Set-Cookie refresh after 24h, code=%d cookies=%d", rec2.Code, len(rec2.Result().Cookies()))
	}
	if rec2.Result().Cookies()[0].MaxAge != int(DefaultCookieMaxAge.Seconds()) {
		t.Fatalf("expected 400-day cookie MaxAge, got %d", rec2.Result().Cookies()[0].MaxAge)
	}

	// Assign device to user "u42", then revoke all devices for "u42".
	devs := eng.ListDevices("")
	if err := eng.AssignDevice(devs[0].ID, "u42", "alice"); err != nil {
		t.Fatalf("AssignDevice: %v", err)
	}
	if len(eng.ListDevices("u42")) != 1 {
		t.Fatalf("expected assigned device under user u42")
	}
	n, err := eng.RevokeUserDevices("u42", "user deleted")
	if err != nil || n != 1 {
		t.Fatalf("RevokeUserDevices: n=%d err=%v", n, err)
	}
	r3 := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	r3.AddCookie(ck)
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, r3)
	if rec3.Code != http.StatusNotFound {
		t.Fatalf("revoked user's device expected 404, got %d", rec3.Code)
	}
}

func TestDeviceAutoExpiryAndKnockDeviceLimit(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	sec := testSecret()
	eng, err := NewEngine(Options{
		Secret:            sec,
		MaxDevicesPerUser: 1,
		Now:               func() time.Time { return now },
	})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))

	// Knock #1 for u1 succeeds.
	tok1, _ := SignKnock(sec, KnockClaims{Kind: "admit", UserID: "u1", Username: "bob", ExpiresAt: now.Add(time.Hour)})
	p1 := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok1, nil)
	p1.RemoteAddr = "203.0.113.10:1000"
	r1 := httptest.NewRecorder()
	h.ServeHTTP(r1, p1)
	if r1.Code != http.StatusSeeOther {
		t.Fatalf("knock #1 expected 303, got %d", r1.Code)
	}
	ck1 := r1.Result().Cookies()[0]

	// Knock #2 for u1 hits per-user device limit (403) without burning token.
	tok2, _ := SignKnock(sec, KnockClaims{Kind: "admit", UserID: "u1", Username: "bob", ExpiresAt: now.Add(500 * 24 * time.Hour)})
	p2 := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok2, nil)
	p2.RemoteAddr = "203.0.113.11:1000"
	r2 := httptest.NewRecorder()
	h.ServeHTTP(r2, p2)
	if r2.Code != http.StatusForbidden {
		t.Fatalf("knock #2 over device limit expected 403, got %d", r2.Code)
	}

	// Advance 401 idle days: browser #1 expires automatically on the server, freeing u1's slot!
	now = now.Add(401 * 24 * time.Hour)
	staleReq := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	staleReq.AddCookie(ck1)
	staleRec := httptest.NewRecorder()
	h.ServeHTTP(staleRec, staleReq)
	if staleRec.Code != http.StatusNotFound {
		t.Fatalf("idle 401-day browser expected 404, got %d", staleRec.Code)
	}
	if st := eng.Status(); st.ActiveDeviceCount != 0 {
		t.Fatalf("expected 0 active devices after browser expiry, got %d", st.ActiveDeviceCount)
	}

	// Knock #2 now succeeds because expired browser no longer counts toward u1's limit.
	p2Retry := httptest.NewRequest(http.MethodPost, "/_airlock/knock/"+tok2, nil)
	p2Retry.RemoteAddr = "203.0.113.12:1000"
	r2Retry := httptest.NewRecorder()
	h.ServeHTTP(r2Retry, p2Retry)
	if r2Retry.Code != http.StatusSeeOther {
		t.Fatalf("knock #2 after auto-expiry expected 303, got %d", r2Retry.Code)
	}

	// App tokens also stay alive while active and auto-expire after 400 idle days.
	win, err := eng.OpenPair(OpenPairRequest{UserID: "u2", Username: "carol"})
	if err != nil {
		t.Fatalf("OpenPair u2: %v", err)
	}
	pr := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`","device_name":"TV"}`))
	pr.Header.Set("Content-Type", "application/json")
	prRec := httptest.NewRecorder()
	h.ServeHTTP(prRec, pr)
	var tv struct {
		DeviceToken string `json:"device_token"`
	}
	_ = json.Unmarshal(prRec.Body.Bytes(), &tv)

	// Touch after 300 days keeps the app alive (sliding window).
	now = now.Add(300 * 24 * time.Hour)
	aliveReq := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	aliveReq.Header.Set(HeaderAirlockToken, tv.DeviceToken)
	aliveRec := httptest.NewRecorder()
	h.ServeHTTP(aliveRec, aliveReq)
	if aliveRec.Code != http.StatusOK {
		t.Fatalf("active TV at 300 days expected 200, got %d", aliveRec.Code)
	}

	// Idle 401 days after last activity: app expires automatically and frees u2's device slot.
	now = now.Add(401 * 24 * time.Hour)
	deadReq := httptest.NewRequest(http.MethodGet, "/api/v1/items", nil)
	deadReq.Header.Set(HeaderAirlockToken, tv.DeviceToken)
	deadRec := httptest.NewRecorder()
	h.ServeHTTP(deadRec, deadReq)
	if deadRec.Code != http.StatusGone || deadRec.Header().Get(HeaderAirlockError) != "device_revoked" {
		t.Fatalf("idle 401-day TV expected 410 device_revoked, got %d %s", deadRec.Code, deadRec.Body.String())
	}
	if _, err := eng.OpenPair(OpenPairRequest{UserID: "u2", Username: "carol"}); err != nil {
		t.Fatalf("expected u2 device slot freed after TV auto-expiry, got %v", err)
	}
}

func FuzzVerifyKnock(f *testing.F) {
	sec := testSecret()
	now := time.Unix(1_700_000_000, 0).UTC()
	tok, _ := SignKnock(sec, KnockClaims{Kind: "invite", ExpiresAt: now.Add(time.Hour)})
	f.Add(tok)
	f.Add("not-a-token")
	f.Add("a.b.c")
	f.Fuzz(func(t *testing.T, in string) {
		_, _ = VerifyKnock(sec, in, now)
	})
}

func FuzzVerifyStreamPass(f *testing.F) {
	sec := testSecret()
	now := time.Unix(1_700_000_000, 0).UTC()
	f.Add(WrapStreamURL(sec, "dev1", "/stream/direct/tok1", now.Add(time.Hour)))
	f.Add("/_airlock/s/a.b.c/stream/direct/x")
	f.Add("/_airlock/s/dev1.9999999999.mac/stream/direct/../secret")
	f.Fuzz(func(t *testing.T, in string) {
		_, _, _ = VerifyStreamPass(sec, in, now)
	})
}

func FuzzVerifyForwardStamp(f *testing.F) {
	sec := testSecret()
	now := time.Unix(1_700_000_000, 0).UTC()
	f.Add("GET", "/api/v1/items", SignForwardStamp(sec, "GET", "/api/v1/items", now.Unix(), "dev1", "1.2.3.4", "https"))
	f.Add("POST", "/", "v1|0|a|b|c|d")
	f.Fuzz(func(t *testing.T, method, reqPath, hdr string) {
		_, _ = VerifyForwardStamp(sec, method, reqPath, hdr, now)
	})
}

func TestPairContractForNativeApps(t *testing.T) {
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	eng, err := NewEngine(Options{Secret: testSecret(), MaxDevicesPerUser: 2, Now: func() time.Time { return now }})
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	h := eng.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))
	do := func(method, target, body, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, strings.NewReader(body))
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set(HeaderAirlockToken, token)
		}
		req.RemoteAddr = "198.51.100.9:1234"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	type pairResp struct {
		DeviceID    string `json:"device_id"`
		DeviceToken string `json:"device_token"`
		Label       string `json:"label"`
	}
	pair := func(code, name string) (pairResp, *httptest.ResponseRecorder) {
		rec := do(http.MethodPost, "/_airlock/pair", `{"code":"`+code+`","device_name":"`+name+`"}`, "")
		var out pairResp
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out, rec
	}

	// Default user-opened code lasts 10 minutes, and opening a second code keeps the first.
	w1, err := eng.OpenPair(OpenPairRequest{UserID: "u1", Label: "Living Room"})
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	if got := w1.ExpiresAt.Sub(now); got != 10*time.Minute {
		t.Fatalf("default pairing TTL = %v, want 10m", got)
	}
	w2, err := eng.OpenPair(OpenPairRequest{UserID: "u1"})
	if err != nil {
		t.Fatalf("OpenPair #2: %v", err)
	}

	// The label typed on the phone wins over the TV's own name; without one the TV name is used.
	tv1, rec := pair(w1.Code, "Samsung TV")
	if rec.Code != http.StatusCreated || tv1.Label != "Living Room" {
		t.Fatalf("pair #1: %d label=%q body=%s", rec.Code, tv1.Label, rec.Body.String())
	}
	tv2, rec := pair(w2.Code, "LG TV")
	if rec.Code != http.StatusCreated || tv2.Label != "LG TV" {
		t.Fatalf("pair #2 (first code must survive a second OpenPair): %d label=%q", rec.Code, tv2.Label)
	}
	devs := eng.ListDevices("u1")
	for _, d := range devs {
		if d.ID == tv1.DeviceID && d.PairCodeHash != HashPairCode(testSecret(), w1.Code) {
			t.Fatalf("device not bound to its pairing code hash")
		}
	}

	// At the device limit a code is rejected but NOT consumed, so it works once a slot frees up.
	eng.mu.Lock()
	eng.pairings[NormalizePairingCode("ZZZZ-9999")] = &pairWindow{UserID: "u1", MaxDevices: 2, ExpiresAt: now.Add(time.Minute)}
	eng.mu.Unlock()
	if _, rec := pair("ZZZZ-9999", "Phone"); rec.Code != http.StatusForbidden {
		t.Fatalf("limit reached expected 403, got %d", rec.Code)
	}

	// A device can forget itself with only its token; that frees the slot.
	if rec := do(http.MethodDelete, "/_airlock/device", "", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("tokenless forget expected 404, got %d", rec.Code)
	}
	if rec := do(http.MethodDelete, "/_airlock/device", "", "not-a-real-token"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown-token forget expected 404, got %d", rec.Code)
	}
	if rec := do(http.MethodDelete, "/_airlock/device", "", tv2.DeviceToken); rec.Code != http.StatusNoContent {
		t.Fatalf("self-forget expected 204, got %d %s", rec.Code, rec.Body.String())
	}
	if _, rec := pair("ZZZZ-9999", "Phone"); rec.Code != http.StatusCreated {
		t.Fatalf("code should still work after a slot freed, got %d", rec.Code)
	}

	// A removed app token gets a distinct 410 device_revoked; strangers still get the stealth 404.
	rec = do(http.MethodGet, "/api/v1/items", "", tv2.DeviceToken)
	if rec.Code != http.StatusGone || rec.Header().Get(HeaderAirlockError) != "device_revoked" || !strings.Contains(rec.Body.String(), `"device_revoked"`) {
		t.Fatalf("revoked token expected 410 device_revoked, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := do(http.MethodGet, "/api/v1/items", "", "made-up-token"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown token expected 404, got %d", rec.Code)
	}
	if rec := do(http.MethodDelete, "/_airlock/device", "", tv2.DeviceToken); rec.Code != http.StatusNotFound {
		t.Fatalf("forgetting twice expected 404, got %d", rec.Code)
	}
	// A revoked browser cookie still gets the plain 404 (no oracle for cookie jars).
	creq := httptest.NewRequest(http.MethodGet, "/", nil)
	creq.AddCookie(&http.Cookie{Name: CookieNamePlain, Value: tv2.DeviceToken})
	crec := httptest.NewRecorder()
	h.ServeHTTP(crec, creq)
	if crec.Code != http.StatusNotFound {
		t.Fatalf("revoked cookie expected 404, got %d", crec.Code)
	}

	// Open-code cap per user drops the oldest window.
	var codes []string
	for i := 0; i < maxOpenPairingsPerUser+2; i++ {
		now = now.Add(time.Second)
		w, err := eng.OpenPair(OpenPairRequest{UserID: "u9"})
		if err != nil {
			t.Fatalf("OpenPair u9: %v", err)
		}
		codes = append(codes, NormalizePairingCode(w.Code))
	}
	eng.mu.Lock()
	n := 0
	for _, w := range eng.pairings {
		if w.UserID == "u9" {
			n++
		}
	}
	_, oldestKept := eng.pairings[codes[0]]
	eng.mu.Unlock()
	if n != maxOpenPairingsPerUser || oldestKept {
		t.Fatalf("open windows for u9 = %d (oldest kept=%v), want %d with oldest dropped", n, oldestKept, maxOpenPairingsPerUser)
	}

	// Exhaust this IP's /_airlock/* rate limit: unknown tokens get the stealth 404, but a valid
	// self-forget still succeeds, so a client never mistakes a rate-limit 404 for "already removed".
	for i := 0; i < 40; i++ {
		do(http.MethodGet, "/_airlock/pair/NOPE-0000", "", "")
	}
	if rec := do(http.MethodDelete, "/_airlock/device", "", "not-a-real-token"); rec.Code != http.StatusNotFound {
		t.Fatalf("rate-limited unknown-token forget expected 404, got %d", rec.Code)
	}
	if rec := do(http.MethodDelete, "/_airlock/device", "", tv1.DeviceToken); rec.Code != http.StatusNoContent {
		t.Fatalf("rate-limited valid self-forget expected 204, got %d", rec.Code)
	}
}

func TestSafeRedirectPathRejectsOffOriginTargets(t *testing.T) {
	for _, bad := range []string{
		"", "evil.com", "https://evil.com", "//evil.com", "/\\evil.com", "\\\\evil.com",
		"/a\\b", "/\t/evil.com", "/\r\nLocation: https://evil.com", "/\x00", "/x\x7f",
		" //evil.com", "javascript:alert(1)", "/%zz",
		"/%2F/evil.com", "/%2f%2fevil.com", "/%5Cevil.com", "/%5c%5cevil.com", "/a%5Cb",
		"/%09/evil.com", "/%0d%0aLocation:%20https://evil.com", "/%00", "/x%7F",
	} {
		if got := SafeRedirectPath(bad); got != "/" {
			t.Errorf("SafeRedirectPath(%q) = %q; want \"/\"", bad, got)
		}
	}
	for _, ok := range []string{"/", "/ok?a=1", "/movies/abc#top", "/a/b/c?next=%2Fx", " /library ", "/a%2Fb", "/search?q=%5C", "/caf%C3%A9"} {
		if got := SafeRedirectPath(ok); got != strings.TrimSpace(ok) {
			t.Errorf("SafeRedirectPath(%q) = %q; want it kept", ok, got)
		}
	}
}
