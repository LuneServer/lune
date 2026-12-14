package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

func extractSessionToken(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		AccessToken string `json:"access_token"`
		Token       string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if body.AccessToken != "" {
		return body.AccessToken
	}
	if body.Token != "" {
		return body.Token
	}
	for _, c := range rec.Result().Cookies() {
		if c.Name == sessionCookieName && c.Value != "" {
			return c.Value
		}
	}
	t.Fatalf("no session token in response (status=%d): %s", rec.Code, rec.Body.String())
	return ""
}

func setupAirlockTest(t *testing.T, requireApproval bool) (luneHandler http.Handler, airlockHandler http.Handler, eng *airlock.Engine, db *store.Store, secret []byte, dataDir string, adminToken string) {
	t.Helper()
	ctx := context.Background()
	dataDir = t.TempDir()
	var err error
	db, err = store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	secret = []byte("0123456789abcdef0123456789abcdef")
	eng, err = airlock.NewEngine(airlock.Options{
		StatePath:            filepath.Join(dataDir, "airlock", "state.json"),
		Secret:               secret,
		BlockAdminRoutes:     true,
		RequireAdminApproval: requireApproval,
	})
	if err != nil {
		t.Fatalf("airlock.NewEngine: %v", err)
	}

	// Serve Airlock's ControlHandler over a short /tmp Unix socket path so macOS's 104-char sun_path limit is respected.
	sockDir, err := os.MkdirTemp("/tmp", "la")
	if err != nil {
		t.Fatalf("MkdirTemp /tmp: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(sockDir) })
	ctrlSock := filepath.Join(sockDir, "c.sock")
	ctrlLn, err := net.Listen("unix", ctrlSock)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	ctrlSrv := &http.Server{Handler: eng.ControlHandler()}
	go func() { _ = ctrlSrv.Serve(ctrlLn) }()
	t.Cleanup(func() {
		_ = ctrlSrv.Close()
		_ = ctrlLn.Close()
	})

	airlockCtrl := NewUnixAirlockClient(ctrlSock, secret)
	luneHandler = NewHandler(Dependencies{
		Config: config.Config{
			DataDir:                dataDir,
			EdgeMode:               config.EdgeModeProxy,
			PublicURL:              "https://lune.example.com",
			AirlockEnabled:         true,
			AirlockBlockAdmin:      true,
			AirlockRequireApproval: requireApproval,
			AirlockMaxDevices:      8,
			SetupToken:             "TEST-SETUP-CODE",
		},
		Store:         db,
		AirlockCtrl:   airlockCtrl,
		AirlockSecret: secret,
		StartedAt:     time.Now(),
	})
	airlockHandler = eng.Handler(luneHandler)

	// Setup first admin over LAN.
	setupReq := httptest.NewRequest(http.MethodPost, "/api/v1/setup", strings.NewReader(`{"username":"admin","password":"Password123!","display_name":"Admin","setup_token":"TEST-SETUP-CODE"}`))
	setupReq.Header.Set("Content-Type", "application/json")
	setupReq.RemoteAddr = "127.0.0.1:43210"
	setupRec := httptest.NewRecorder()
	luneHandler.ServeHTTP(setupRec, setupReq)
	if setupRec.Code != http.StatusCreated {
		t.Fatalf("setup admin failed: %d %s", setupRec.Code, setupRec.Body.String())
	}
	for _, c := range setupRec.Result().Cookies() {
		if c.Name == sessionCookieName && c.Value != "" {
			adminToken = c.Value
		}
	}
	if adminToken == "" {
		t.Fatalf("expected lune_session cookie from setup")
	}
	return luneHandler, airlockHandler, eng, db, secret, dataDir, adminToken
}

func TestAirlockEndToEndInviteStreamPassAndRevocation(t *testing.T) {
	luneH, airlockH, _, db, secret, dataDir, adminTok := setupAirlockTest(t, false)
	ctx := context.Background()

	// Seed a library + media file so we can test real direct-link wrapping & streaming through lune-airlock.
	mediaFile := filepath.Join(dataDir, "sample.mp4")
	if err := os.WriteFile(mediaFile, []byte("fake-mp4-bytes-for-stream-pass"), 0o644); err != nil {
		t.Fatalf("write media file: %v", err)
	}
	lib := store.Library{ID: "lib-test-1", Name: "Movies", Kind: "movies", RootPath: dataDir}
	if err := db.CreateLibrary(ctx, lib); err != nil {
		t.Fatalf("CreateLibrary: %v", err)
	}
	item := store.MediaItem{
		ID:        "item-test-1",
		LibraryID: lib.ID,
		Kind:      "movie",
		Title:     "Test Movie",
		FilePath:  mediaFile,
		FileSize:  30,
		Container: "mp4",
	}
	if err := db.UpsertMediaItem(ctx, item); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}

	// 1. Admin creates an invite over LAN -> gets preview-safe knock_path.
	invReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/invites", strings.NewReader(`{"label":"Alice Phone","role":"member","all_libraries":true}`))
	invReq.Header.Set("Content-Type", "application/json")
	invReq.Header.Set("Authorization", "Bearer "+adminTok)
	invReq.RemoteAddr = "127.0.0.1:43210"
	invRec := httptest.NewRecorder()
	luneH.ServeHTTP(invRec, invReq)
	if invRec.Code != http.StatusCreated {
		t.Fatalf("create invite: %d %s", invRec.Code, invRec.Body.String())
	}
	var invResp struct {
		Token     string `json:"token"`
		KnockPath string `json:"knock_path"`
	}
	_ = json.Unmarshal(invRec.Body.Bytes(), &invResp)
	if !strings.HasPrefix(invResp.KnockPath, "/_airlock/knock/") {
		t.Fatalf("expected knock_path, got %q", invResp.KnockPath)
	}

	// 2. Unadmitted stranger hitting Lune via lune-airlock gets stealth 404.
	stranger := httptest.NewRecorder()
	airlockH.ServeHTTP(stranger, httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil))
	if stranger.Code != http.StatusNotFound {
		t.Fatalf("unadmitted request expected 404, got %d", stranger.Code)
	}

	// 3. Alice's phone knocks: GET preview doesn't burn, POST admits browser & sets cookie.
	getRec := httptest.NewRecorder()
	airlockH.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, invResp.KnockPath, nil))
	if getRec.Code != http.StatusOK {
		t.Fatalf("knock GET expected 200, got %d", getRec.Code)
	}
	postReq := httptest.NewRequest(http.MethodPost, invResp.KnockPath, nil)
	postReq.RemoteAddr = "203.0.113.44:5000"
	postRec := httptest.NewRecorder()
	airlockH.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusSeeOther {
		t.Fatalf("knock POST expected 303, got %d", postRec.Code)
	}
	airlockCookie := postRec.Result().Cookies()[0]

	// 4. Invariant check: admitted device WITHOUT a Lune login still gets 401 on /api/v1/users/me!
	meUnauth := httptest.NewRequest(http.MethodGet, "/api/v1/users/me", nil)
	meUnauth.AddCookie(airlockCookie)
	meUnauth.RemoteAddr = "203.0.113.44:5001"
	meRec := httptest.NewRecorder()
	airlockH.ServeHTTP(meRec, meUnauth)
	if meRec.Code != http.StatusUnauthorized {
		t.Fatalf("gate stamp must NEVER authenticate user; expected 401, got %d", meRec.Code)
	}

	// 5. Alice accepts invite through lune-airlock and gets a Lune account token.
	accReq := httptest.NewRequest(http.MethodPost, "/api/v1/invites/"+invResp.Token+"/accept", strings.NewReader(`{"username":"alice","password":"Password123!","client_kind":"app"}`))
	accReq.Header.Set("Content-Type", "application/json")
	accReq.AddCookie(airlockCookie)
	accReq.RemoteAddr = "203.0.113.44:5002"
	accRec := httptest.NewRecorder()
	airlockH.ServeHTTP(accRec, accReq)
	if accRec.Code != http.StatusCreated {
		t.Fatalf("accept invite through gate: %d %s", accRec.Code, accRec.Body.String())
	}
	aliceTok := extractSessionToken(t, accRec)

	// Verify Alice's invite-admitted gate device is automatically assigned to Alice (shows up in /api/v1/airlock/devices).
	myDevsReq := httptest.NewRequest(http.MethodGet, "/api/v1/airlock/devices", nil)
	myDevsReq.Header.Set("Authorization", "Bearer "+aliceTok)
	myDevsReq.AddCookie(airlockCookie)
	myDevsReq.RemoteAddr = "203.0.113.44:5002"
	myDevsRec := httptest.NewRecorder()
	airlockH.ServeHTTP(myDevsRec, myDevsReq)
	var myDevs struct {
		Devices []airlock.Device `json:"devices"`
	}
	_ = json.Unmarshal(myDevsRec.Body.Bytes(), &myDevs)
	if myDevsRec.Code != http.StatusOK || len(myDevs.Devices) != 1 || myDevs.Devices[0].Username != "alice" {
		t.Fatalf("expected invite-admitted device assigned to alice, got code=%d body=%s", myDevsRec.Code, myDevsRec.Body.String())
	}

	// 6. Alice requests direct-link through lune-airlock -> URLs are wrapped in revocable stream passes!
	dlReq := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/direct-link", nil)
	dlReq.Header.Set("Authorization", "Bearer "+aliceTok)
	dlReq.AddCookie(airlockCookie)
	dlReq.RemoteAddr = "203.0.113.44:5003"
	dlRec := httptest.NewRecorder()
	airlockH.ServeHTTP(dlRec, dlReq)
	if dlRec.Code != http.StatusOK {
		t.Fatalf("direct-link through gate: %d %s", dlRec.Code, dlRec.Body.String())
	}
	var dlResp struct {
		StreamURL   string `json:"stream_url"`
		DownloadURL string `json:"download_url"`
	}
	_ = json.Unmarshal(dlRec.Body.Bytes(), &dlResp)
	if !strings.HasPrefix(dlResp.StreamURL, "/_airlock/s/") || !strings.HasPrefix(dlResp.DownloadURL, "/_airlock/s/") {
		t.Fatalf("expected wrapped stream passes, got stream=%q dl=%q", dlResp.StreamURL, dlResp.DownloadURL)
	}

	// 7. Player fetches wrapped stream URL with NO cookie and NO Authorization header -> 200!
	playReq := httptest.NewRequest(http.MethodGet, dlResp.StreamURL, nil)
	playReq.RemoteAddr = "203.0.113.44:5004"
	playRec := httptest.NewRecorder()
	airlockH.ServeHTTP(playRec, playReq)
	if playRec.Code != http.StatusOK || playRec.Body.String() != "fake-mp4-bytes-for-stream-pass" {
		t.Fatalf("stream pass playback failed: %d body=%q", playRec.Code, playRec.Body.String())
	}

	// 8. Admin lists devices over LAN, revokes Alice's device -> stream pass immediately returns 404!
	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/airlock/devices", nil)
	listReq.Header.Set("Authorization", "Bearer "+adminTok)
	listReq.RemoteAddr = "127.0.0.1:43210"
	listRec := httptest.NewRecorder()
	luneH.ServeHTTP(listRec, listReq)
	var listResp struct {
		Devices []airlock.Device `json:"devices"`
	}
	_ = json.Unmarshal(listRec.Body.Bytes(), &listResp)
	if len(listResp.Devices) != 1 {
		t.Fatalf("expected 1 device, got %d", len(listResp.Devices))
	}
	devID := listResp.Devices[0].ID

	revReq := httptest.NewRequest(http.MethodDelete, "/api/v1/admin/airlock/devices/"+devID, nil)
	revReq.Header.Set("Authorization", "Bearer "+adminTok)
	revReq.RemoteAddr = "127.0.0.1:43210"
	revRec := httptest.NewRecorder()
	luneH.ServeHTTP(revRec, revReq)
	if revRec.Code != http.StatusOK {
		t.Fatalf("admin revoke failed: %d %s", revRec.Code, revRec.Body.String())
	}

	afterRev := httptest.NewRecorder()
	airlockH.ServeHTTP(afterRev, httptest.NewRequest(http.MethodGet, dlResp.StreamURL, nil))
	if afterRev.Code != http.StatusNotFound {
		t.Fatalf("revoked device stream pass expected 404, got %d", afterRev.Code)
	}

	// 9. Signed internal gate-event webhook creates audit + admin notification; unsigned is rejected 404.
	unauthEv := httptest.NewRecorder()
	luneH.ServeHTTP(unauthEv, httptest.NewRequest(http.MethodPost, "/_internal/airlock-event", strings.NewReader(`{"kind":"airlock.device_admitted"}`)))
	if unauthEv.Code != http.StatusNotFound {
		t.Fatalf("unsigned /_internal/airlock-event expected 404, got %d", unauthEv.Code)
	}
	evBody, _ := json.Marshal(airlock.Event{Kind: "airlock.device_admitted", DeviceID: devID, Label: "Alice Phone", Username: "alice", ClientIP: "203.0.113.44", Detail: "admitted browser", Timestamp: time.Now().UTC()})
	evReq := httptest.NewRequest(http.MethodPost, "/_internal/airlock-event", bytes.NewReader(evBody))
	evReq.Header.Set("Content-Type", "application/json")
	evReq.Header.Set(airlock.HeaderAirlockCtrl, airlock.SignControl(secret, http.MethodPost, "/_internal/airlock-event", time.Now().UTC().Unix(), evBody))
	evRec := httptest.NewRecorder()
	luneH.ServeHTTP(evRec, evReq)
	if evRec.Code != http.StatusNoContent {
		t.Fatalf("signed /_internal/airlock-event expected 204, got %d", evRec.Code)
	}

	// 10. Forged X-Lune-Airlock-Stamp directly on LAN is stripped and does not wrap stream URLs.
	forgedReq := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/direct-link", nil)
	forgedReq.Header.Set("Authorization", "Bearer "+aliceTok)
	forgedReq.Header.Set(airlock.HeaderAirlockStamp, "v1|9999999999|evil|1.2.3.4|https|badsig")
	forgedReq.RemoteAddr = "127.0.0.1:43210"
	forgedRec := httptest.NewRecorder()
	luneH.ServeHTTP(forgedRec, forgedReq)
	var lanDL struct {
		StreamURL string `json:"stream_url"`
	}
	_ = json.Unmarshal(forgedRec.Body.Bytes(), &lanDL)
	if !strings.HasPrefix(lanDL.StreamURL, "/stream/direct/") {
		t.Fatalf("forged stamp should be ignored on LAN, got %q", lanDL.StreamURL)
	}
}

func TestAirlockPendingApprovalAndLocalModeAutoDisable(t *testing.T) {
	luneH, airlockH, eng, _, _, dataDir, adminTok := setupAirlockTest(t, true)

	// Admin opens an admin-approved pairing code for a manually created user ("mom").
	createU := httptest.NewRequest(http.MethodPost, "/api/v1/admin/users", strings.NewReader(`{"username":"mom","password":"Password123!","role":"member","all_libraries":true}`))
	createU.Header.Set("Content-Type", "application/json")
	createU.Header.Set("Authorization", "Bearer "+adminTok)
	createU.RemoteAddr = "127.0.0.1:43210"
	createURec := httptest.NewRecorder()
	luneH.ServeHTTP(createURec, createU)
	if createURec.Code != http.StatusCreated {
		t.Fatalf("create user mom: %d %s", createURec.Code, createURec.Body.String())
	}
	var momUser struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(createURec.Body.Bytes(), &momUser)

	// Log in as mom over LAN to test self-service pairing under require_admin_approval=true.
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(`{"username":"mom","password":"Password123!","client_kind":"app"}`))
	loginReq.Header.Set("Content-Type", "application/json")
	loginReq.RemoteAddr = "127.0.0.1:43210"
	loginRec := httptest.NewRecorder()
	luneH.ServeHTTP(loginRec, loginReq)
	momTok := extractSessionToken(t, loginRec)

	pairOpen := httptest.NewRequest(http.MethodPost, "/api/v1/airlock/pair", strings.NewReader(`{"label":"Mom TV"}`))
	pairOpen.Header.Set("Content-Type", "application/json")
	pairOpen.Header.Set("Authorization", "Bearer "+momTok)
	pairOpen.RemoteAddr = "127.0.0.1:43210"
	pairRec := httptest.NewRecorder()
	luneH.ServeHTTP(pairRec, pairOpen)
	if pairRec.Code != http.StatusCreated {
		t.Fatalf("open self-service pair: %d %s", pairRec.Code, pairRec.Body.String())
	}
	var win airlock.OpenPairResponse
	_ = json.Unmarshal(pairRec.Body.Bytes(), &win)

	// TV redeems code -> starts pending!
	redeem := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`","device_name":"LG OLED"}`))
	redeem.Header.Set("Content-Type", "application/json")
	redeem.RemoteAddr = "198.51.100.20:3333"
	redeemRec := httptest.NewRecorder()
	airlockH.ServeHTTP(redeemRec, redeem)
	var paired struct {
		DeviceID    string `json:"device_id"`
		DeviceToken string `json:"device_token"`
		Pending     bool   `json:"pending"`
	}
	_ = json.Unmarshal(redeemRec.Body.Bytes(), &paired)
	if !paired.Pending {
		t.Fatalf("expected pending=true when require_admin_approval is enabled")
	}

	// Pending app gets 403 pending_approval until admin approves (and direct LAN redeem is refused 403 without burning ticket).
	blocked := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	blocked.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	blockedRec := httptest.NewRecorder()
	airlockH.ServeHTTP(blockedRec, blocked)
	if blockedRec.Code != http.StatusForbidden || !strings.Contains(blockedRec.Body.String(), "pending_approval") {
		t.Fatalf("pending TV expected 403 pending_approval, got %d %s", blockedRec.Code, blockedRec.Body.String())
	}
	lanRedeem := httptest.NewRequest(http.MethodPost, "/api/v1/auth/pair/redeem", strings.NewReader(`{"code":"`+win.Code+`","client_kind":"app"}`))
	lanRedeem.Header.Set("Content-Type", "application/json")
	lanRedeem.RemoteAddr = "127.0.0.1:43210"
	lanRedeemRec := httptest.NewRecorder()
	luneH.ServeHTTP(lanRedeemRec, lanRedeem)
	if lanRedeemRec.Code != http.StatusForbidden {
		t.Fatalf("direct LAN redeem must be rejected 403, got %d", lanRedeemRec.Code)
	}

	// Admin approves via /api/v1/admin/airlock/devices/{id}/approve.
	apprReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/airlock/devices/"+paired.DeviceID+"/approve", nil)
	apprReq.Header.Set("Authorization", "Bearer "+adminTok)
	apprReq.RemoteAddr = "127.0.0.1:43210"
	apprRec := httptest.NewRecorder()
	luneH.ServeHTTP(apprRec, apprReq)
	if apprRec.Code != http.StatusOK {
		t.Fatalf("admin approve: %d %s", apprRec.Code, apprRec.Body.String())
	}

	// Another user's admitted device cannot redeem mom's pairing code (403) and must not burn it.
	adminWin, _ := eng.OpenPair(airlock.OpenPairRequest{UserID: "other-user", AdminApproved: true})
	otherPair := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+adminWin.Code+`"}`))
	otherPair.Header.Set("Content-Type", "application/json")
	otherPairRec := httptest.NewRecorder()
	airlockH.ServeHTTP(otherPairRec, otherPair)
	var otherDev struct {
		DeviceToken string `json:"device_token"`
	}
	_ = json.Unmarshal(otherPairRec.Body.Bytes(), &otherDev)
	wrongDevRedeem := httptest.NewRequest(http.MethodPost, "/api/v1/auth/pair/redeem", strings.NewReader(`{"code":"`+win.Code+`","client_kind":"app"}`))
	wrongDevRedeem.Header.Set("Content-Type", "application/json")
	wrongDevRedeem.Header.Set(airlock.HeaderAirlockToken, otherDev.DeviceToken)
	wrongDevRec := httptest.NewRecorder()
	airlockH.ServeHTTP(wrongDevRec, wrongDevRedeem)
	if wrongDevRec.Code != http.StatusForbidden {
		t.Fatalf("other user's device redeeming mom's code expected 403, got %d %s", wrongDevRec.Code, wrongDevRec.Body.String())
	}

	// Mom's OTHER admitted device (paired with a different code) cannot use the TV's code either,
	// even before any bind event has arrived: only the device that used this exact code may redeem.
	momWin2, _ := eng.OpenPair(airlock.OpenPairRequest{UserID: momUser.ID, Username: "mom", AdminApproved: true})
	momPair2 := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+momWin2.Code+`","device_name":"Mom Phone"}`))
	momPair2.Header.Set("Content-Type", "application/json")
	momPair2Rec := httptest.NewRecorder()
	airlockH.ServeHTTP(momPair2Rec, momPair2)
	var momDev2 struct {
		DeviceToken string `json:"device_token"`
	}
	_ = json.Unmarshal(momPair2Rec.Body.Bytes(), &momDev2)
	sibRedeem := httptest.NewRequest(http.MethodPost, "/api/v1/auth/pair/redeem", strings.NewReader(`{"code":"`+win.Code+`","client_kind":"app"}`))
	sibRedeem.Header.Set("Content-Type", "application/json")
	sibRedeem.Header.Set(airlock.HeaderAirlockToken, momDev2.DeviceToken)
	sibRec := httptest.NewRecorder()
	airlockH.ServeHTTP(sibRec, sibRedeem)
	if sibRec.Code != http.StatusForbidden || sibRec.Header().Get("X-Lune-Pair-Error") != "pair_ticket_wrong_device" {
		t.Fatalf("mom's other device redeeming the TV's code expected 403 pair_ticket_wrong_device, got %d %s", sibRec.Code, sibRec.Body.String())
	}

	// The label mom typed on her phone ("Mom TV") wins over the TV's own name ("LG OLED").
	for _, d := range eng.ListDevices(momUser.ID) {
		if d.ID == paired.DeviceID && d.Label != "Mom TV" {
			t.Fatalf("paired TV label = %q, want phone label %q", d.Label, "Mom TV")
		}
	}

	// Now TV reaches Lune and signs in as mom with the SAME code (one-code TV sign-in)!
	okReq := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	okReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	okRec := httptest.NewRecorder()
	airlockH.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("approved TV expected 200, got %d", okRec.Code)
	}

	redeemAuth := httptest.NewRequest(http.MethodPost, "/api/v1/auth/pair/redeem", strings.NewReader(`{"code":"`+win.Code+`","client_kind":"app","client_name":"LG OLED"}`))
	redeemAuth.Header.Set("Content-Type", "application/json")
	redeemAuth.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	redeemAuth.RemoteAddr = "198.51.100.20:3334"
	redeemAuthRec := httptest.NewRecorder()
	airlockH.ServeHTTP(redeemAuthRec, redeemAuth)
	if redeemAuthRec.Code != http.StatusOK {
		t.Fatalf("one-code TV sign-in redeem failed: %d %s", redeemAuthRec.Code, redeemAuthRec.Body.String())
	}
	tvSessTok := extractSessionToken(t, redeemAuthRec)
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/users/me", nil)
	meReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	meReq.Header.Set("Authorization", "Bearer "+tvSessTok)
	meReq.RemoteAddr = "198.51.100.20:3335"
	meRec := httptest.NewRecorder()
	airlockH.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK || !strings.Contains(meRec.Body.String(), `"username":"mom"`) {
		t.Fatalf("TV signed-in /users/me expected mom, got %d %s", meRec.Code, meRec.Body.String())
	}

	// Replaying the same code on /api/v1/auth/pair/redeem must fail 401 (single-use ticket burned).
	replayAuth := httptest.NewRequest(http.MethodPost, "/api/v1/auth/pair/redeem", strings.NewReader(`{"code":"`+win.Code+`","client_kind":"app"}`))
	replayAuth.Header.Set("Content-Type", "application/json")
	replayAuth.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	replayAuth.RemoteAddr = "198.51.100.20:3336"
	replayAuthRec := httptest.NewRecorder()
	airlockH.ServeHTTP(replayAuthRec, replayAuth)
	if replayAuthRec.Code != http.StatusBadRequest || replayAuthRec.Header().Get("X-Lune-Pair-Error") != "pair_ticket_invalid" {
		t.Fatalf("replayed pair ticket expected 400 pair_ticket_invalid, got %d %s", replayAuthRec.Code, replayAuthRec.Body.String())
	}

	// Disabling user "mom" automatically revokes mom's gate devices!
	disReq := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/users/"+momUser.ID, strings.NewReader(`{"disabled":true}`))
	disReq.Header.Set("Content-Type", "application/json")
	disReq.Header.Set("Authorization", "Bearer "+adminTok)
	disReq.RemoteAddr = "127.0.0.1:43210"
	disRec := httptest.NewRecorder()
	luneH.ServeHTTP(disRec, disReq)
	if disRec.Code != http.StatusOK {
		t.Fatalf("disable user mom: %d %s", disRec.Code, disRec.Body.String())
	}
	afterDis := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	afterDis.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	afterDisRec := httptest.NewRecorder()
	airlockH.ServeHTTP(afterDisRec, afterDis)
	if afterDisRec.Code != http.StatusGone || afterDisRec.Header().Get(airlock.HeaderAirlockError) != "device_revoked" {
		t.Fatalf("disabled user's TV expected 410 device_revoked at gate, got %d %s", afterDisRec.Code, afterDisRec.Body.String())
	}

	// Switching edge_mode to local auto-disables airlock_enabled and updates airlock-runtime.env.
	putNet := httptest.NewRequest(http.MethodPut, "/api/v1/admin/network/config", strings.NewReader(`{"edge_mode":"local","airlock_enabled":true}`))
	putNet.Header.Set("Content-Type", "application/json")
	putNet.Header.Set("Authorization", "Bearer "+adminTok)
	putNet.RemoteAddr = "127.0.0.1:43210"
	putRec := httptest.NewRecorder()
	luneH.ServeHTTP(putRec, putNet)
	if putRec.Code != http.StatusOK {
		t.Fatalf("put network config: %d %s", putRec.Code, putRec.Body.String())
	}
	var netCfg config.NetworkConfig
	_ = json.Unmarshal(putRec.Body.Bytes(), &netCfg)
	if netCfg.AirlockEnabled {
		t.Fatalf("expected local mode to auto-disable airlock_enabled")
	}
	envBytes, err := os.ReadFile(filepath.Join(dataDir, "airlock-runtime.env"))
	if err != nil || !strings.Contains(string(envBytes), "AIRLOCK_ENABLED=false") {
		t.Fatalf("unexpected airlock-runtime.env: err=%v content=%q", err, string(envBytes))
	}
}

func TestAirlockBlockAdminRoleDowngradeAndNoAdminLANOnlyConflict(t *testing.T) {
	luneH, airlockH, eng, _, _, _, adminTok := setupAirlockTest(t, false)

	// Admit a device through Airlock.
	win, err := eng.OpenPair(airlock.OpenPairRequest{UserID: "admin", Username: "admin", Label: "Admin Laptop", AdminApproved: true})
	if err != nil {
		t.Fatalf("OpenPair: %v", err)
	}
	pairReq := httptest.NewRequest(http.MethodPost, "/_airlock/pair", strings.NewReader(`{"code":"`+win.Code+`","device_name":"Admin Laptop"}`))
	pairReq.Header.Set("Content-Type", "application/json")
	pairReq.RemoteAddr = "198.51.100.77:4444"
	pairRec := httptest.NewRecorder()
	airlockH.ServeHTTP(pairRec, pairReq)
	if pairRec.Code != http.StatusCreated {
		t.Fatalf("pair failed: %d %s", pairRec.Code, pairRec.Body.String())
	}
	var paired struct {
		DeviceToken string `json:"device_token"`
	}
	_ = json.Unmarshal(pairRec.Body.Bytes(), &paired)

	// 1. With airlock_block_admin=true (and admin_lan_only=false), admin arriving via Airlock
	// is downgraded to "member" so non-/api/v1/admin/* admin endpoints are also blocked.
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	meReq.Header.Set("Authorization", "Bearer "+adminTok)
	meReq.RemoteAddr = "198.51.100.77:4445"
	meRec := httptest.NewRecorder()
	airlockH.ServeHTTP(meRec, meReq)
	if meRec.Code != http.StatusOK {
		t.Fatalf("airlock /auth/me: %d %s", meRec.Code, meRec.Body.String())
	}
	var meBody struct {
		User UserDTO `json:"user"`
	}
	_ = json.Unmarshal(meRec.Body.Bytes(), &meBody)
	if meBody.User.Role != "member" {
		t.Fatalf("airlock admin role with airlock_block_admin=true = %q, want member", meBody.User.Role)
	}

	libReq := httptest.NewRequest(http.MethodPost, "/api/v1/libraries", strings.NewReader(`{"name":"Root","kind":"movies","root_path":"/"}`))
	libReq.Header.Set("Content-Type", "application/json")
	libReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	libReq.Header.Set("Authorization", "Bearer "+adminTok)
	libReq.RemoteAddr = "198.51.100.77:4446"
	libRec := httptest.NewRecorder()
	airlockH.ServeHTTP(libRec, libReq)
	if libRec.Code != http.StatusForbidden {
		t.Fatalf("airlock POST /api/v1/libraries with airlock_block_admin=true = %d, want 403", libRec.Code)
	}

	// Direct LAN request still retains full admin role.
	lanMeReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	lanMeReq.Header.Set("Authorization", "Bearer "+adminTok)
	lanMeReq.RemoteAddr = "127.0.0.1:43210"
	lanMeRec := httptest.NewRecorder()
	luneH.ServeHTTP(lanMeRec, lanMeReq)
	_ = json.Unmarshal(lanMeRec.Body.Bytes(), &meBody)
	if meBody.User.Role != "admin" {
		t.Fatalf("LAN admin role = %q, want admin", meBody.User.Role)
	}

	// 2. Disable airlock_block_admin while admin_lan_only=true: Airlock's toggle governs Airlock
	// traffic and must not be silently overridden by admin_lan_only.
	putNet := httptest.NewRequest(http.MethodPut, "/api/v1/admin/network/config", strings.NewReader(`{"edge_mode":"proxy","public_url":"https://lune.example.com","admin_lan_only":true,"airlock_enabled":true,"airlock_block_admin":false}`))
	putNet.Header.Set("Content-Type", "application/json")
	putNet.Header.Set("Authorization", "Bearer "+adminTok)
	putNet.RemoteAddr = "127.0.0.1:43210"
	putRec := httptest.NewRecorder()
	luneH.ServeHTTP(putRec, putNet)
	if putRec.Code != http.StatusOK {
		t.Fatalf("put network config: %d %s", putRec.Code, putRec.Body.String())
	}

	meReq2 := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	meReq2.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	meReq2.Header.Set("Authorization", "Bearer "+adminTok)
	meReq2.RemoteAddr = "198.51.100.77:4447"
	meRec2 := httptest.NewRecorder()
	airlockH.ServeHTTP(meRec2, meReq2)
	_ = json.Unmarshal(meRec2.Body.Bytes(), &meBody)
	if meBody.User.Role != "admin" {
		t.Fatalf("airlock admin role with airlock_block_admin=false = %q, want admin", meBody.User.Role)
	}

	adminCfgReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/network/config", nil)
	adminCfgReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	adminCfgReq.Header.Set("Authorization", "Bearer "+adminTok)
	adminCfgReq.RemoteAddr = "198.51.100.77:4448"
	adminCfgRec := httptest.NewRecorder()
	airlockH.ServeHTTP(adminCfgRec, adminCfgReq)
	if adminCfgRec.Code != http.StatusOK {
		t.Fatalf("airlock GET /api/v1/admin/network/config with airlock_block_admin=false = %d %s, want 200", adminCfgRec.Code, adminCfgRec.Body.String())
	}

	// 3. Trying to turn airlock_block_admin back on from inside an Airlock session is refused (422)
	// even if the client appears from a LAN/hairpin IP, preventing self-lockout.
	lockoutReq := httptest.NewRequest(http.MethodPut, "/api/v1/admin/network/config", strings.NewReader(`{"edge_mode":"proxy","public_url":"https://lune.example.com","admin_lan_only":true,"airlock_enabled":true,"airlock_block_admin":true}`))
	lockoutReq.Header.Set("Content-Type", "application/json")
	lockoutReq.Header.Set(airlock.HeaderAirlockToken, paired.DeviceToken)
	lockoutReq.Header.Set("Authorization", "Bearer "+adminTok)
	lockoutReq.RemoteAddr = "192.168.1.50:4449"
	lockoutRec := httptest.NewRecorder()
	airlockH.ServeHTTP(lockoutRec, lockoutReq)
	if lockoutRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("re-enabling airlock_block_admin from Airlock session = %d %s, want 422", lockoutRec.Code, lockoutRec.Body.String())
	}
}

func TestCrowdSecPausedWhenAirlockActive(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	lapi := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"new":[{"id":1,"scope":"ip","value":"198.51.100.88","type":"ban","duration":"1h"}],"deleted":[]}`))
	}))
	defer lapi.Close()

	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	cs := security.NewCrowdSecBouncer(ctx, "test", nil)
	t.Cleanup(cs.Close)

	h := NewHandler(Dependencies{
		Config: config.Config{
			DataDir:           dataDir,
			EdgeMode:          config.EdgeModeProxy,
			PublicURL:         "https://lune.example.com",
			AirlockEnabled:    true,
			AirlockBlockAdmin: true,
			CrowdSecEnabled:   true,
			CrowdSecURL:       lapi.URL,
			CrowdSecAPIKey:    "cs-live-key",
			SetupToken:        "TEST-SETUP-CODE",
		},
		Store:    db,
		CrowdSec: cs,
	})

	if st := cs.Status(); st.Enabled {
		t.Fatalf("expected CrowdSec bouncer to be paused when Airlock is active, got %+v", st)
	}

	// Requests from an IP on the mock LAPI blocklist must not be rejected while Airlock owns the edge.
	req := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	req.RemoteAddr = "198.51.100.88:5555"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/system/info with Airlock active + CrowdSec configured = %d, want 200", rec.Code)
	}
}
