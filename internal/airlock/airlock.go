package airlock

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	airlockCSP      = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
	knockHTML       = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Continue</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0b0f;color:#e8eaf0;font-family:system-ui,sans-serif;padding:24px}.c{width:100%;max-width:360px;background:#131620;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:17px}p{margin:0 0 18px;font-size:13px;color:#9aa3b2}.w{margin:0 0 16px;padding:10px 12px;border-radius:10px;background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.35);color:#fcd34d;font-size:12px;text-align:left;line-height:1.45}button{width:100%;height:42px;border:0;border-radius:10px;background:#eef2ff;color:#0a0b0f;font-size:14px;font-weight:600;cursor:pointer}</style></head><body><div class="c"><h1>Confirm access</h1>__WARN__<p>Tap continue to admit this browser.</p><form method="POST"><button type="submit">Continue</button></form></div></body></html>`
	knockInAppWarn  = `<div class="w"><strong>Open in your main browser first.</strong> In-app browsers (WhatsApp, Instagram, Messenger) clear cookies when closed. Tap the menu (⋯ / ⋮) and choose <strong>Open in Safari / Chrome</strong> before continuing.</div>`
	pairConfirmHTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Pair Device</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0b0f;color:#e8eaf0;font-family:system-ui,sans-serif;padding:24px}.c{width:100%;max-width:360px;background:#131620;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:17px}p{margin:0 0 16px;font-size:13px;color:#9aa3b2}.w{margin:0 0 16px;padding:10px 12px;border-radius:10px;background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.35);color:#fcd34d;font-size:12px;text-align:left;line-height:1.45}input{width:100%;height:42px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0b0d14;color:#fff;padding:0 12px;font-size:15px;margin-bottom:12px}button{width:100%;height:42px;border:0;border-radius:10px;background:#eef2ff;color:#0a0b0f;font-size:14px;font-weight:600;cursor:pointer}</style></head><body><div class="c"><h1>Confirm browser access</h1>__WARN__<p>Tap continue to admit this browser through Airlock.</p><form method="POST"><input name="device_name" maxlength="64" placeholder="Device name (optional)"><button type="submit">Continue</button></form></div></body></html>`
	pendingHTML     = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Waiting for Approval</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0b0f;color:#e8eaf0;font-family:system-ui,sans-serif;padding:24px}.c{width:100%;max-width:360px;background:#131620;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:17px}p{margin:0;font-size:13px;color:#9aa3b2;line-height:1.5}</style></head><body><div class="c"><h1>Waiting for admin approval</h1><p>This device is registered and waiting for the server administrator to approve it. Once approved, refresh this page.</p></div></body></html>`
)

type Device struct {
	ID             string     `json:"id"`
	Label          string     `json:"label"`
	UserID         string     `json:"user_id,omitempty"`
	Username       string     `json:"username,omitempty"`
	Kind           string     `json:"kind"` // "browser" | "app"
	TokenHash      string     `json:"token_hash,omitempty"`
	Pending        bool       `json:"pending,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
	LastSeenAt     time.Time  `json:"last_seen_at"`
	CookieIssuedAt time.Time  `json:"cookie_issued_at,omitempty"`
	LastIP         string     `json:"last_ip,omitempty"`
	UserAgent      string     `json:"user_agent,omitempty"`
	RevokedAt      *time.Time `json:"revoked_at,omitempty"`
	RevokeReason   string     `json:"revoke_reason,omitempty"`
	// PairCodeHash is HashPairCode of the one-time pairing code that admitted this device.
	// Lune uses it to bind the matching one-code sign-in ticket to exactly this device.
	PairCodeHash string `json:"pair_code_hash,omitempty"`
}

func (d Device) Active() bool { return d.RevokedAt == nil && !d.Pending }

type Event struct {
	Kind         string    `json:"kind"`
	DeviceID     string    `json:"device_id,omitempty"`
	PairCodeHash string    `json:"pair_code_hash,omitempty"`
	Label        string    `json:"label,omitempty"`
	UserID       string    `json:"user_id,omitempty"`
	Username     string    `json:"username,omitempty"`
	ClientIP     string    `json:"client_ip,omitempty"`
	Detail       string    `json:"detail,omitempty"`
	Timestamp    time.Time `json:"timestamp"`
}

type Status struct {
	Active               bool `json:"active"`
	BlockAdminRoutes     bool `json:"block_admin_routes"`
	RequireAdminApproval bool `json:"require_admin_approval"`
	MaxDevicesPerUser    int  `json:"max_devices_per_user"`
	ActiveDeviceCount    int  `json:"active_device_count"`
	PendingDeviceCount   int  `json:"pending_device_count"`
	ActivePairingWindows int  `json:"active_pairing_windows"`
}

type RuntimeConfig struct {
	BlockAdminRoutes     bool `json:"block_admin_routes"`
	RequireAdminApproval bool `json:"require_admin_approval"`
	MaxDevicesPerUser    int  `json:"max_devices_per_user"`
}

type OpenPairRequest struct {
	UserID        string `json:"user_id"`
	Username      string `json:"username,omitempty"`
	Label         string `json:"label,omitempty"`
	MaxDevices    int    `json:"max_devices,omitempty"`
	TTLSeconds    int    `json:"ttl_seconds,omitempty"`
	AdminApproved bool   `json:"admin_approved,omitempty"`
}

type OpenPairResponse struct {
	Code      string    `json:"code"`
	PairPath  string    `json:"pair_path"`
	ExpiresAt time.Time `json:"expires_at"`
}

type Options struct {
	StatePath            string
	Secret               []byte
	ProxyPrefix          *netip.Prefix
	BlockAdminRoutes     bool
	RequireAdminApproval bool
	MaxDevicesPerUser    int
	Now                  func() time.Time
	OnEvent              func(Event)
	OnPersistError       func(error)
}

type knockUse struct {
	Uses      int       `json:"uses"`
	ExpiresAt time.Time `json:"expires_at"`
}

type pairWindow struct {
	UserID, Username, Label string
	MaxDevices              int
	AdminApproved           bool
	ExpiresAt               time.Time
}

type persistedFile struct {
	Version   int                  `json:"version"`
	Devices   map[string]*Device   `json:"devices"`
	KnockUses map[string]*knockUse `json:"knock_uses"`
}

type rlState struct {
	tokens float64
	last   time.Time
}

type pairFail struct {
	count int
	until time.Time
}

type Engine struct {
	secret         []byte
	statePath      string
	proxyPrefix    *netip.Prefix
	now            func() time.Time
	onEvent        func(Event)
	onPersistError func(error)

	mu          sync.Mutex
	blockAdmin  bool
	requireAppr bool
	maxDevices  int
	devices     map[string]*Device
	byTokenHash map[string]string
	knockUses   map[string]*knockUse
	pairings    map[string]*pairWindow
	pairFails   map[string]*pairFail
	rl          map[string]*rlState
}

func NewEngine(opts Options) (*Engine, error) {
	if len(opts.Secret) < 16 {
		return nil, errors.New("airlock secret must be at least 16 bytes")
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	maxD := opts.MaxDevicesPerUser
	if maxD <= 0 {
		maxD = DefaultMaxDevicesPerUser
	}
	e := &Engine{
		secret: append([]byte(nil), opts.Secret...), statePath: opts.StatePath, proxyPrefix: opts.ProxyPrefix,
		now: nowFn, onEvent: opts.OnEvent, onPersistError: opts.OnPersistError,
		blockAdmin: opts.BlockAdminRoutes, requireAppr: opts.RequireAdminApproval, maxDevices: maxD,
		devices: map[string]*Device{}, byTokenHash: map[string]string{}, knockUses: map[string]*knockUse{},
		pairings: map[string]*pairWindow{}, pairFails: map[string]*pairFail{}, rl: map[string]*rlState{},
	}
	if opts.StatePath != "" {
		if err := verifyWritableDir(filepath.Dir(opts.StatePath)); err != nil {
			return nil, fmt.Errorf("state directory not writable: %w", err)
		}
		if raw, err := os.ReadFile(opts.StatePath); err == nil {
			var pf persistedFile
			if err := json.Unmarshal(raw, &pf); err != nil {
				return nil, err
			}
			for id, d := range pf.Devices {
				e.devices[id] = d
				if d.TokenHash != "" {
					e.byTokenHash[d.TokenHash] = id
				}
			}
			for k, v := range pf.KnockUses {
				e.knockUses[k] = v
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	return e, nil
}

func verifyWritableDir(dir string) error {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".airlock-writecheck-*")
	if err != nil {
		return err
	}
	name := f.Name()
	_ = f.Close()
	return os.Remove(name)
}

func (e *Engine) persistLocked(now time.Time) error {
	if e.statePath == "" {
		return nil
	}
	for k, v := range e.knockUses {
		if !now.Before(v.ExpiresAt) {
			delete(e.knockUses, k)
		}
	}
	if err := os.MkdirAll(filepath.Dir(e.statePath), 0o750); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(persistedFile{Version: 1, Devices: e.devices, KnockUses: e.knockUses}, "", "  ")
	if err != nil {
		return err
	}
	tmp := e.statePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, e.statePath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func (e *Engine) emit(ev Event) {
	if e.onEvent != nil {
		go e.onEvent(ev)
	}
}

func (e *Engine) Handler(upstream http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokenHdr := strings.TrimSpace(r.Header.Get(HeaderAirlockToken))
		StripAirlockHeaders(r.Header)
		clientIP, proto := e.resolveClient(r)
		reqPath := r.URL.Path

		// 1. Revocable path-based stream passes (`/_airlock/s/{dev}.{exp}.{mac}/stream/...`).
		if strings.HasPrefix(reqPath, "/_airlock/s/") {
			devID, rewritten, ok := VerifyStreamPass(e.secret, reqPath, e.now().UTC())
			if !ok || !e.touchDevice(devID, clientIP) {
				writeStealth404(w)
				return
			}
			r.URL.Path, r.URL.RawPath = rewritten, ""
			w.Header().Set("Referrer-Policy", "no-referrer")
			e.forward(w, r, upstream, devID, clientIP, proto)
			return
		}

		// 2. Admission endpoints (`/_airlock/knock/{token}`, `/_airlock/pair`, `/_airlock/pair/{code}`).
		if strings.HasPrefix(reqPath, "/_airlock/") || reqPath == "/_airlock" {
			// A device forgetting itself with a valid token is never rate limited, so the client can't
			// mistake a rate-limit 404 for "already removed". Unknown tokens fall through to the limiter.
			if reqPath == "/_airlock/device" && r.Method == http.MethodDelete && tokenHdr != "" && e.knownToken(tokenHdr) {
				e.handleForgetDevice(w, tokenHdr, clientIP)
				return
			}
			if !e.allowRate(clientIP) {
				writeStealth404(w)
				return
			}
			if tok, ok := strings.CutPrefix(reqPath, "/_airlock/knock/"); ok && tok != "" && !strings.Contains(tok, "/") {
				e.handleKnock(w, r, tok, clientIP, proto)
			} else if code, ok := strings.CutPrefix(reqPath, "/_airlock/pair/"); ok && code != "" && !strings.Contains(code, "/") {
				e.handlePair(w, r, code, clientIP, proto)
			} else if reqPath == "/_airlock/pair" {
				e.handlePair(w, r, "", clientIP, proto)
			} else if reqPath == "/_airlock/device" && r.Method == http.MethodDelete && tokenHdr != "" {
				e.handleForgetDevice(w, tokenHdr, clientIP)
			} else {
				writeStealth404(w)
			}
			return
		}

		// 3. Block internal callback paths and authenticate device token (header or cookie).
		cleanPath := path.Clean("/" + reqPath)
		if cleanPath == "/_internal" || strings.HasPrefix(cleanPath, "/_internal/") {
			writeStealth404(w)
			return
		}
		rawTok, fromCookie := tokenHdr, false
		if rawTok == "" {
			rawTok, fromCookie = readAirlockCookie(r), true
		}
		devID, pending, revoked, refreshCookie := e.authToken(rawTok, clientIP, fromCookie)
		if revoked && !fromCookie {
			// Only a holder of a once-valid app token can see this; strangers still get the stealth 404.
			// 410 (not 401) so client session logic never mistakes it for an expired Lune login.
			w.Header().Set(HeaderAirlockError, "device_revoked")
			writeJSON(w, http.StatusGone, map[string]any{"error": "device_revoked", "detail": "this device was removed from the server; pair it again"})
			return
		}
		if pending {
			if fromCookie {
				writeAirlockHTMLStatus(w, http.StatusAccepted, pendingHTML, r.Method == http.MethodHead)
			} else {
				w.Header().Set(HeaderAirlockError, "pending_approval")
				writeJSON(w, http.StatusForbidden, map[string]any{"error": "pending_approval", "detail": "waiting for server admin approval"})
			}
			return
		}
		if devID == "" {
			writeStealth404(w)
			return
		}
		if refreshCookie {
			setAirlockCookie(w, proto == "https", rawTok)
		}

		e.mu.Lock()
		blockAdmin := e.blockAdmin
		e.mu.Unlock()
		if blockAdmin && isAdminPath(cleanPath) {
			writeJSON(w, http.StatusForbidden, map[string]any{"status": 403, "title": "Forbidden", "detail": "admin routes are disabled through Airlock"})
			return
		}
		e.forward(w, r, upstream, devID, clientIP, proto)
	})
}

func (e *Engine) forward(w http.ResponseWriter, r *http.Request, upstream http.Handler, devID, clientIP, proto string) {
	r.Header.Set(HeaderAirlockStamp, SignForwardStamp(e.secret, r.Method, r.URL.Path, e.now().UTC().Unix(), devID, clientIP, proto))
	upstream.ServeHTTP(w, r)
}

func (e *Engine) handleKnock(w http.ResponseWriter, r *http.Request, tok, clientIP, proto string) {
	now := e.now().UTC()
	claims, err := VerifyKnock(e.secret, tok, now)
	if err != nil {
		writeStealth404(w)
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		e.mu.Lock()
		ku := e.knockUses[claims.Nonce]
		usable := ku == nil || ku.Uses < claims.MaxUses
		e.mu.Unlock()
		if !usable {
			writeStealth404(w)
			return
		}
		warn := ""
		if isInAppBrowser(r.UserAgent()) {
			warn = knockInAppWarn
		}
		writeAirlockHTML(w, strings.Replace(knockHTML, "__WARN__", warn, 1), r.Method == http.MethodHead)
		return
	}
	if r.Method != http.MethodPost || strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") {
		writeStealth404(w)
		return
	}
	devID, rawTok, err := newDeviceCreds()
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	e.mu.Lock()
	e.expireStaleDevicesLocked(now)
	ku := e.knockUses[claims.Nonce]
	if ku != nil && ku.Uses >= claims.MaxUses {
		e.mu.Unlock()
		writeStealth404(w)
		return
	}
	if claims.UserID != "" && e.maxDevices > 0 && e.activeCountLocked(claims.UserID) >= e.maxDevices {
		e.mu.Unlock()
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "maximum admitted devices reached"})
		return
	}
	createdKU := ku == nil
	if createdKU {
		ku = &knockUse{ExpiresAt: claims.ExpiresAt}
		e.knockUses[claims.Nonce] = ku
	}
	ku.Uses++
	dev, ev := e.stageDeviceLocked(devID, rawTok, fallbackStr(trimStr(claims.Label, 64), "Admitted Browser"), claims.UserID, claims.Username, "browser", claims.RequireApproval, clientIP, r.UserAgent(), "knock", now)
	if err := e.persistLocked(now); err != nil {
		delete(e.devices, dev.ID)
		delete(e.byTokenHash, dev.TokenHash)
		ku.Uses--
		if createdKU {
			delete(e.knockUses, claims.Nonce)
		}
		e.mu.Unlock()
		e.reportPersistErr(err)
		http.Error(w, "state storage unavailable", http.StatusServiceUnavailable)
		return
	}
	e.mu.Unlock()

	e.emit(ev)
	setAirlockCookie(w, proto == "https", rawTok)
	if dev.Pending {
		writeAirlockHTMLStatus(w, http.StatusAccepted, pendingHTML, false)
		return
	}
	http.Redirect(w, r, SafeRedirectPath(claims.Redirect), http.StatusSeeOther)
}

func (e *Engine) handlePair(w http.ResponseWriter, r *http.Request, pathCode, clientIP, proto string) {
	now := e.now().UTC()
	ipKey := fallbackStr(clientIP, "unknown")

	// Strict stealth: bare GET /_airlock/pair always returns 404.
	// GET /_airlock/pair/{code} returns the confirm form ONLY when {code} matches an open pairing window.
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		norm := NormalizePairingCode(pathCode)
		if norm == "" {
			writeStealth404(w)
			return
		}
		e.mu.Lock()
		e.prunePairingsLocked(now)
		locked := e.pairFails[ipKey] != nil && now.Before(e.pairFails[ipKey].until)
		_, valid := e.pairings[norm]
		if !locked && !valid {
			e.recordPairFailLocked(ipKey, now)
		}
		e.mu.Unlock()
		if locked || !valid {
			writeStealth404(w)
			return
		}
		warn := ""
		if isInAppBrowser(r.UserAgent()) {
			warn = knockInAppWarn
		}
		writeAirlockHTML(w, strings.Replace(pairConfirmHTML, "__WARN__", warn, 1), r.Method == http.MethodHead)
		return
	}
	if r.Method != http.MethodPost {
		writeStealth404(w)
		return
	}

	isJSON := strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type"))), "application/json")
	r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
	var codeRaw, devName string
	if isJSON {
		var in struct {
			Code       string `json:"code"`
			DeviceName string `json:"device_name"`
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			writeStealth404(w)
			return
		}
		codeRaw, devName = fallbackStr(in.Code, pathCode), in.DeviceName
	} else {
		if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") || r.ParseForm() != nil {
			writeStealth404(w)
			return
		}
		codeRaw, devName = fallbackStr(pathCode, r.FormValue("code")), r.FormValue("device_name")
	}

	devID, rawTok, err := newDeviceCreds()
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	norm := NormalizePairingCode(codeRaw)

	e.mu.Lock()
	e.expireStaleDevicesLocked(now)
	e.prunePairingsLocked(now)
	if pf := e.pairFails[ipKey]; pf != nil && now.Before(pf.until) {
		e.mu.Unlock()
		writeStealth404(w)
		return
	}
	win, ok := e.pairings[norm]
	if !ok {
		e.recordPairFailLocked(ipKey, now)
		e.mu.Unlock()
		writeStealth404(w)
		return
	}
	delete(e.pairFails, ipKey)
	// Check the device limit before consuming the code, so a full account can free a slot and retry.
	if win.MaxDevices > 0 && e.activeCountLocked(win.UserID) >= win.MaxDevices {
		e.mu.Unlock()
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "maximum admitted devices reached"})
		return
	}
	delete(e.pairings, norm)
	kind := "browser"
	if isJSON {
		kind = "app"
	}
	// A label typed by the user when opening the code ("Living Room") wins over the device's own name.
	label := fallbackStr(win.Label, fallbackStr(trimStr(devName, 64), "Paired Device"))
	admitted, ev := e.stageDeviceLocked(devID, rawTok, label, win.UserID, win.Username, kind, e.requireAppr && !win.AdminApproved, clientIP, r.UserAgent(), "pairing code", now)
	admitted.PairCodeHash = HashPairCode(e.secret, norm)
	ev.PairCodeHash = admitted.PairCodeHash
	if err := e.persistLocked(now); err != nil {
		delete(e.devices, admitted.ID)
		delete(e.byTokenHash, admitted.TokenHash)
		e.pairings[norm] = win
		e.mu.Unlock()
		e.reportPersistErr(err)
		http.Error(w, "state storage unavailable", http.StatusServiceUnavailable)
		return
	}
	e.mu.Unlock()

	e.emit(ev)
	if isJSON {
		resp := map[string]any{"device_id": admitted.ID, "device_token": rawTok, "label": admitted.Label, "pending": admitted.Pending}
		if admitted.Pending {
			resp["message"] = "Device paired — waiting for server admin approval."
		}
		writeJSON(w, http.StatusCreated, resp)
		return
	}
	setAirlockCookie(w, proto == "https", rawTok)
	if admitted.Pending {
		writeAirlockHTMLStatus(w, http.StatusAccepted, pendingHTML, false)
		return
	}
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (e *Engine) recordPairFailLocked(ipKey string, now time.Time) {
	if len(e.pairFails) > 4096 {
		for k, v := range e.pairFails {
			if !now.Before(v.until) && v.count < 10 {
				delete(e.pairFails, k)
			}
		}
	}
	pf := e.pairFails[ipKey]
	if pf == nil || !now.Before(pf.until) && pf.count >= 10 {
		pf = &pairFail{}
		e.pairFails[ipKey] = pf
	}
	pf.count++
	if pf.count >= 10 {
		pf.until = now.Add(10 * time.Minute)
	}
}

func (e *Engine) stageDeviceLocked(id, rawTok, label, userID, username, kind string, pending bool, clientIP, ua, via string, now time.Time) (*Device, Event) {
	dev := &Device{
		ID: id, Label: label, UserID: userID, Username: username, Kind: kind,
		TokenHash: HashToken(rawTok), Pending: pending, CreatedAt: now, LastSeenAt: now,
		LastIP: clientIP, UserAgent: trimStr(ua, 180),
	}
	if kind == "browser" {
		dev.CookieIssuedAt = now
	}
	e.devices[id], e.byTokenHash[dev.TokenHash] = dev, id
	evKind := "airlock.device_admitted"
	if pending {
		evKind = "airlock.device_pending"
	}
	return dev, Event{Kind: evKind, DeviceID: id, Label: label, UserID: userID, Username: username, ClientIP: clientIP, Detail: fmt.Sprintf("admitted %s %q via %s", kind, label, via), Timestamp: now}
}

// authToken resolves a device token. It returns the active device ID, or pending=true for a
// device awaiting approval, or revoked=true for a token that belonged to a revoked/expired device.
func (e *Engine) authToken(rawTok, clientIP string, fromCookie bool) (devID string, pending, revoked, refresh bool) {
	if rawTok == "" {
		return "", false, false, false
	}
	now := e.now().UTC()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.expireStaleDevicesLocked(now)
	id, ok := e.byTokenHash[HashToken(rawTok)]
	if !ok {
		return "", false, false, false
	}
	dev := e.devices[id]
	if dev == nil {
		return "", false, false, false
	}
	if dev.RevokedAt != nil {
		return "", false, true, false
	}
	if dev.Pending {
		return "", true, false, false
	}
	if fromCookie && (dev.CookieIssuedAt.IsZero() || now.Sub(dev.CookieIssuedAt) >= 24*time.Hour) {
		dev.CookieIssuedAt = now
		refresh = true
	}
	e.touchLocked(dev, clientIP, now, refresh)
	return id, false, false, refresh
}

// knownToken reports whether rawTok belongs to a device that is not yet revoked.
func (e *Engine) knownToken(rawTok string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	id, ok := e.byTokenHash[HashToken(rawTok)]
	return ok && e.devices[id] != nil && e.devices[id].RevokedAt == nil
}

// handleForgetDevice lets an app remove its own device ("Forget this server") using only its
// device token, so it does not need a Lune session and does not keep counting toward the
// per-user device limit. Unknown or already-revoked tokens get the stealth 404.
func (e *Engine) handleForgetDevice(w http.ResponseWriter, rawTok, clientIP string) {
	e.mu.Lock()
	id, ok := e.byTokenHash[HashToken(rawTok)]
	dev := e.devices[id]
	e.mu.Unlock()
	if !ok || dev == nil || dev.RevokedAt != nil {
		writeStealth404(w)
		return
	}
	if err := e.RevokeDevice(id, "forgotten by device"); err != nil {
		e.reportPersistErr(err)
		http.Error(w, "state storage unavailable", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (e *Engine) touchDevice(devID, clientIP string) bool {
	now := e.now().UTC()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.expireStaleDevicesLocked(now)
	dev := e.devices[devID]
	if dev == nil || !dev.Active() {
		return false
	}
	e.touchLocked(dev, clientIP, now, false)
	return true
}

func (e *Engine) touchLocked(dev *Device, clientIP string, now time.Time, forcePersist bool) {
	dirty := forcePersist || now.Sub(dev.LastSeenAt) > 5*time.Minute || (clientIP != "" && dev.LastIP != clientIP)
	dev.LastSeenAt = now
	if clientIP != "" {
		dev.LastIP = clientIP
	}
	if dirty {
		if err := e.persistLocked(now); err != nil {
			e.reportPersistErr(err)
		}
	}
}

func (e *Engine) reportPersistErr(err error) {
	if e.onPersistError != nil && err != nil {
		e.onPersistError(err)
	}
}

func (e *Engine) ControlHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 32<<10))
		if err != nil || !VerifyControl(e.secret, r.Method, r.URL.Path, r.Header.Get(HeaderAirlockCtrl), body, e.now().UTC()) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
			return
		}
		p := r.URL.Path
		switch {
		case r.Method == http.MethodGet && p == "/_airlock_ctrl/status":
			writeJSON(w, http.StatusOK, e.Status())
		case r.Method == http.MethodGet && p == "/_airlock_ctrl/devices":
			writeJSON(w, http.StatusOK, map[string]any{"devices": e.ListDevices(r.URL.Query().Get("user_id"))})
		case r.Method == http.MethodPost && strings.HasPrefix(p, "/_airlock_ctrl/devices/") && strings.HasSuffix(p, "/approve"):
			id := strings.TrimSuffix(strings.TrimPrefix(p, "/_airlock_ctrl/devices/"), "/approve")
			writeCtrlErr(w, e.ApproveDevice(id))
		case r.Method == http.MethodPost && strings.HasPrefix(p, "/_airlock_ctrl/devices/") && strings.HasSuffix(p, "/assign"):
			id := strings.TrimSuffix(strings.TrimPrefix(p, "/_airlock_ctrl/devices/"), "/assign")
			var in struct {
				UserID   string `json:"user_id"`
				Username string `json:"username"`
			}
			if json.Unmarshal(body, &in) != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
				return
			}
			writeCtrlErr(w, e.AssignDevice(id, in.UserID, in.Username))
		case r.Method == http.MethodDelete && strings.HasPrefix(p, "/_airlock_ctrl/devices/"):
			writeCtrlErr(w, e.RevokeDevice(strings.TrimPrefix(p, "/_airlock_ctrl/devices/"), r.URL.Query().Get("reason")))
		case r.Method == http.MethodDelete && strings.HasPrefix(p, "/_airlock_ctrl/users/") && strings.HasSuffix(p, "/devices"):
			uid := strings.TrimSuffix(strings.TrimPrefix(p, "/_airlock_ctrl/users/"), "/devices")
			n, err := e.RevokeUserDevices(uid, r.URL.Query().Get("reason"))
			if err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"revoked": n})
		case r.Method == http.MethodPost && p == "/_airlock_ctrl/pair":
			var req OpenPairRequest
			if json.Unmarshal(body, &req) != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
				return
			}
			res, err := e.OpenPair(req)
			if err != nil {
				code := http.StatusBadRequest
				if errors.Is(err, ErrDeviceLimitReached) {
					code = http.StatusForbidden
				}
				writeJSON(w, code, map[string]any{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusCreated, res)
		case r.Method == http.MethodPut && p == "/_airlock_ctrl/config":
			var cfg RuntimeConfig
			if json.Unmarshal(body, &cfg) != nil {
				writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
				return
			}
			e.UpdateConfig(cfg)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		default:
			writeJSON(w, http.StatusNotFound, map[string]any{"error": "not found"})
		}
	})
}

func writeCtrlErr(w http.ResponseWriter, err error) {
	if err == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	code := http.StatusServiceUnavailable
	if errors.Is(err, ErrDeviceNotFound) {
		code = http.StatusNotFound
	}
	writeJSON(w, code, map[string]any{"error": err.Error()})
}

func (e *Engine) Status() Status {
	now := e.now().UTC()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.expireStaleDevicesLocked(now)
	e.prunePairingsLocked(now)
	active, pending := 0, 0
	for _, d := range e.devices {
		if d.RevokedAt == nil {
			if d.Pending {
				pending++
			} else {
				active++
			}
		}
	}
	return Status{Active: true, BlockAdminRoutes: e.blockAdmin, RequireAdminApproval: e.requireAppr, MaxDevicesPerUser: e.maxDevices, ActiveDeviceCount: active, PendingDeviceCount: pending, ActivePairingWindows: len(e.pairings)}
}

func (e *Engine) ListDevices(userID string) []Device {
	now := e.now().UTC()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.expireStaleDevicesLocked(now)
	out := make([]Device, 0, len(e.devices))
	for _, d := range e.devices {
		if userID != "" && d.UserID != userID {
			continue
		}
		cp := *d
		cp.TokenHash = ""
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Active() != out[j].Active() {
			return out[i].Active()
		}
		return out[i].LastSeenAt.After(out[j].LastSeenAt)
	})
	return out
}

func (e *Engine) ApproveDevice(id string) error {
	now := e.now().UTC()
	e.mu.Lock()
	dev, ok := e.devices[strings.TrimSpace(id)]
	if !ok || dev.RevokedAt != nil {
		e.mu.Unlock()
		return ErrDeviceNotFound
	}
	prev := dev.Pending
	dev.Pending = false
	if err := e.persistLocked(now); err != nil {
		dev.Pending = prev
		e.mu.Unlock()
		return err
	}
	cp := *dev
	e.mu.Unlock()
	e.emit(Event{Kind: "airlock.device_approved", DeviceID: cp.ID, Label: cp.Label, UserID: cp.UserID, Username: cp.Username, ClientIP: cp.LastIP, Detail: fmt.Sprintf("approved device %q", cp.Label), Timestamp: now})
	return nil
}

func (e *Engine) AssignDevice(id, userID, username string) error {
	now := e.now().UTC()
	e.mu.Lock()
	dev, ok := e.devices[strings.TrimSpace(id)]
	if !ok || dev.RevokedAt != nil {
		e.mu.Unlock()
		return ErrDeviceNotFound
	}
	prevUID, prevName := dev.UserID, dev.Username
	dev.UserID, dev.Username = strings.TrimSpace(userID), strings.TrimSpace(username)
	if err := e.persistLocked(now); err != nil {
		dev.UserID, dev.Username = prevUID, prevName
		e.mu.Unlock()
		return err
	}
	e.mu.Unlock()
	return nil
}

func (e *Engine) RevokeDevice(id, reason string) error {
	reason = fallbackStr(reason, "revoked")
	now := e.now().UTC()
	e.mu.Lock()
	dev, ok := e.devices[strings.TrimSpace(id)]
	if !ok {
		e.mu.Unlock()
		return ErrDeviceNotFound
	}
	if dev.RevokedAt == nil {
		prevPending, prevReason := dev.Pending, dev.RevokeReason
		t := now
		dev.RevokedAt, dev.RevokeReason, dev.Pending = &t, reason, false
		if err := e.persistLocked(now); err != nil {
			dev.RevokedAt, dev.RevokeReason, dev.Pending = nil, prevReason, prevPending
			e.mu.Unlock()
			return err
		}
	}
	cp := *dev
	e.mu.Unlock()
	e.emit(Event{Kind: "airlock.device_revoked", DeviceID: cp.ID, Label: cp.Label, UserID: cp.UserID, Username: cp.Username, ClientIP: cp.LastIP, Detail: reason, Timestamp: now})
	return nil
}

func (e *Engine) RevokeUserDevices(userID, reason string) (int, error) {
	uid := strings.TrimSpace(userID)
	if uid == "" {
		return 0, nil
	}
	reason = fallbackStr(reason, "user removed or disabled")
	now := e.now().UTC()
	e.mu.Lock()
	type snap struct {
		dev     *Device
		pending bool
		reason  string
	}
	var changed []snap
	for _, d := range e.devices {
		if d.UserID == uid && d.RevokedAt == nil {
			changed = append(changed, snap{dev: d, pending: d.Pending, reason: d.RevokeReason})
			t := now
			d.RevokedAt, d.RevokeReason, d.Pending = &t, reason, false
		}
	}
	if len(changed) > 0 {
		if err := e.persistLocked(now); err != nil {
			for _, s := range changed {
				s.dev.RevokedAt, s.dev.RevokeReason, s.dev.Pending = nil, s.reason, s.pending
			}
			e.mu.Unlock()
			return 0, err
		}
	}
	events := make([]Event, 0, len(changed))
	for _, s := range changed {
		d := s.dev
		events = append(events, Event{Kind: "airlock.device_revoked", DeviceID: d.ID, Label: d.Label, UserID: d.UserID, Username: d.Username, ClientIP: d.LastIP, Detail: reason, Timestamp: now})
	}
	e.mu.Unlock()
	for _, ev := range events {
		e.emit(ev)
	}
	return len(changed), nil
}

func (e *Engine) OpenPair(req OpenPairRequest) (OpenPairResponse, error) {
	uid := strings.TrimSpace(req.UserID)
	if uid == "" {
		return OpenPairResponse{}, errors.New("user_id required")
	}
	code, err := GeneratePairingCode()
	if err != nil {
		return OpenPairResponse{}, err
	}
	now := e.now().UTC()
	ttl := DefaultPairingTTL
	if req.TTLSeconds > 0 {
		ttl = min(max(time.Duration(req.TTLSeconds)*time.Second, 30*time.Second), 15*time.Minute)
	}
	e.mu.Lock()
	e.expireStaleDevicesLocked(now)
	e.prunePairingsLocked(now)
	maxD := req.MaxDevices
	if maxD <= 0 {
		maxD = e.maxDevices
	}
	if maxD > 0 && e.activeCountLocked(uid) >= maxD {
		e.mu.Unlock()
		return OpenPairResponse{}, ErrDeviceLimitReached
	}
	// Several codes may be open at once (e.g. pairing two TVs back to back); cap per user and
	// drop the oldest so one account cannot pile up windows.
	var mine []string
	for k, w := range e.pairings {
		if w.UserID == uid {
			mine = append(mine, k)
		}
	}
	for len(mine) >= maxOpenPairingsPerUser {
		oldest := 0
		for i, k := range mine {
			if e.pairings[k].ExpiresAt.Before(e.pairings[mine[oldest]].ExpiresAt) {
				oldest = i
			}
		}
		delete(e.pairings, mine[oldest])
		mine = append(mine[:oldest], mine[oldest+1:]...)
	}
	exp := now.Add(ttl)
	e.pairings[NormalizePairingCode(code)] = &pairWindow{UserID: uid, Username: strings.TrimSpace(req.Username), Label: trimStr(req.Label, 64), MaxDevices: maxD, AdminApproved: req.AdminApproved, ExpiresAt: exp}
	e.mu.Unlock()
	return OpenPairResponse{Code: code, PairPath: "/_airlock/pair/" + code, ExpiresAt: exp}, nil
}

func (e *Engine) UpdateConfig(cfg RuntimeConfig) {
	e.mu.Lock()
	e.blockAdmin, e.requireAppr = cfg.BlockAdminRoutes, cfg.RequireAdminApproval
	if cfg.MaxDevicesPerUser > 0 && cfg.MaxDevicesPerUser <= 100 {
		e.maxDevices = cfg.MaxDevicesPerUser
	}
	e.mu.Unlock()
}

func (e *Engine) activeCountLocked(userID string) int {
	n := 0
	for _, d := range e.devices {
		if d.RevokedAt == nil && (userID == "" || d.UserID == userID) {
			n++
		}
	}
	return n
}

func (e *Engine) prunePairingsLocked(now time.Time) {
	for k, w := range e.pairings {
		if !now.Before(w.ExpiresAt) {
			delete(e.pairings, k)
		}
	}
}

func (e *Engine) expireStaleDevicesLocked(now time.Time) {
	changed := false
	for _, d := range e.devices {
		if d.RevokedAt != nil {
			continue
		}
		var ref time.Time
		if d.Kind == "browser" {
			ref = d.CookieIssuedAt
		}
		if ref.IsZero() {
			ref = d.LastSeenAt
		}
		if ref.IsZero() {
			ref = d.CreatedAt
		}
		if !ref.IsZero() && now.Sub(ref) > DefaultCookieMaxAge {
			t := now
			d.RevokedAt, d.RevokeReason, d.Pending = &t, "expired", false
			changed = true
		}
	}
	if changed {
		if err := e.persistLocked(now); err != nil {
			e.reportPersistErr(err)
		}
	}
}

func (e *Engine) allowRate(ip string) bool {
	ip = fallbackStr(ip, "unknown")
	now := e.now()
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.rl) > 4096 {
		for k, b := range e.rl {
			if now.Sub(b.last) > 5*time.Minute {
				delete(e.rl, k)
			}
		}
	}
	b, ok := e.rl[ip]
	if !ok {
		e.rl[ip] = &rlState{tokens: 14, last: now}
		return true
	}
	b.tokens = min(b.tokens+now.Sub(b.last).Seconds()*2.0, 15.0)
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens -= 1
	return true
}

func (e *Engine) resolveClient(r *http.Request) (string, string) {
	proto := "http"
	if r.TLS != nil {
		proto = "https"
	}
	host := r.RemoteAddr
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	peer, err := netip.ParseAddr(strings.TrimSpace(host))
	if err != nil {
		return "", proto
	}
	peer = peer.Unmap()
	if e.proxyPrefix != nil && e.proxyPrefix.Contains(peer) {
		if strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
			proto = "https"
		}
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			if addr, err := netip.ParseAddr(strings.TrimSpace(parts[len(parts)-1])); err == nil {
				return addr.Unmap().String(), proto
			}
		}
	}
	return peer.String(), proto
}

func StripAirlockHeaders(h http.Header) {
	for k := range h {
		if strings.HasPrefix(strings.ToLower(k), "x-lune-airlock-") {
			delete(h, k)
		}
	}
}

func newDeviceCreds() (string, string, error) {
	id, err := randomHex(16)
	if err != nil {
		return "", "", err
	}
	tok, err := randomHex(32)
	return id, tok, err
}

func readAirlockCookie(r *http.Request) string {
	for _, n := range []string{CookieNameSecure, CookieNamePlain} {
		if c, err := r.Cookie(n); err == nil && c.Value != "" {
			return c.Value
		}
	}
	return ""
}

func setAirlockCookie(w http.ResponseWriter, secure bool, rawToken string) {
	name := CookieNamePlain
	if secure {
		name = CookieNameSecure
	}
	http.SetCookie(w, &http.Cookie{Name: name, Value: rawToken, Path: "/", HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode, MaxAge: int(DefaultCookieMaxAge.Seconds())})
}

func isAdminPath(c string) bool {
	return c == "/api/v1/admin" || strings.HasPrefix(c, "/api/v1/admin/") ||
		c == "/api/v1/setup" || strings.HasPrefix(c, "/api/v1/setup/") ||
		c == "/console" || strings.HasPrefix(c, "/console/")
}

// writeStealth404 writes Go's standard http.NotFound response so unadmitted requests
// are indistinguishable from any default Go HTTP server (no custom Airlock fingerprint).
func writeStealth404(w http.ResponseWriter) {
	http.Error(w, "404 page not found", http.StatusNotFound)
}

func writeAirlockHTML(w http.ResponseWriter, body string, headOnly bool) {
	writeAirlockHTMLStatus(w, http.StatusOK, body, headOnly)
}

func writeAirlockHTMLStatus(w http.ResponseWriter, status int, body string, headOnly bool) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", airlockCSP)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	w.WriteHeader(status)
	if !headOnly {
		_, _ = io.WriteString(w, body)
	}
}

func isInAppBrowser(ua string) bool {
	u := strings.ToLower(ua)
	for _, sig := range []string{"whatsapp", "instagram", "fban", "fbav", "fb_iab", "messenger", "snapchat", "tiktok", "bytedancewebview", "line/"} {
		if strings.Contains(u, sig) {
			return true
		}
	}
	return false
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func trimStr(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}

func fallbackStr(s, fb string) string {
	if s != "" {
		return s
	}
	return fb
}
