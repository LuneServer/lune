package gate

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
	gateCSP   = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
	knockHTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Continue</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0b0f;color:#e8eaf0;font-family:system-ui,sans-serif;padding:24px}.c{width:100%;max-width:340px;background:#131620;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:17px}p{margin:0 0 18px;font-size:13px;color:#9aa3b2}button{width:100%;height:42px;border:0;border-radius:10px;background:#eef2ff;color:#0a0b0f;font-size:14px;font-weight:600;cursor:pointer}</style></head><body><div class="c"><h1>Confirm access</h1><p>Tap continue to admit this browser.</p><form method="POST"><button type="submit">Continue</button></form></div></body></html>`
	pairHTML  = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Pair Device</title><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0b0f;color:#e8eaf0;font-family:system-ui,sans-serif;padding:24px}.c{width:100%;max-width:360px;background:#131620;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:24px}h1{margin:0 0 8px;font-size:17px}p{margin:0 0 16px;font-size:13px;color:#9aa3b2}input{width:100%;height:42px;border-radius:10px;border:1px solid rgba(255,255,255,.15);background:#0b0d14;color:#fff;padding:0 12px;font-size:16px;margin-bottom:12px}input[name=code]{text-align:center;letter-spacing:.18em;text-transform:uppercase}button{width:100%;height:42px;border:0;border-radius:10px;background:#eef2ff;color:#0a0b0f;font-size:14px;font-weight:600;cursor:pointer}</style></head><body><div class="c"><h1>Pair device</h1><p>Enter the 8-character pairing code.</p><form method="POST" action="/_gate/pair"><input name="code" required maxlength="16" autocomplete="off" placeholder="XXXX-XXXX"><input name="device_name" maxlength="64" placeholder="Device name (optional)"><button type="submit">Pair</button></form></div></body></html>`
)

type Device struct {
	ID           string     `json:"id"`
	Label        string     `json:"label"`
	UserID       string     `json:"user_id,omitempty"`
	Username     string     `json:"username,omitempty"`
	Kind         string     `json:"kind"` // "browser" | "app"
	TokenHash    string     `json:"token_hash,omitempty"`
	Pending      bool       `json:"pending,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	LastSeenAt   time.Time  `json:"last_seen_at"`
	LastIP       string     `json:"last_ip,omitempty"`
	UserAgent    string     `json:"user_agent,omitempty"`
	RevokedAt    *time.Time `json:"revoked_at,omitempty"`
	RevokeReason string     `json:"revoke_reason,omitempty"`
}

func (d Device) Active() bool { return d.RevokedAt == nil && !d.Pending }

type Event struct {
	Kind      string    `json:"kind"`
	DeviceID  string    `json:"device_id,omitempty"`
	Label     string    `json:"label,omitempty"`
	UserID    string    `json:"user_id,omitempty"`
	Username  string    `json:"username,omitempty"`
	ClientIP  string    `json:"client_ip,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	Timestamp time.Time `json:"timestamp"`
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
	Code        string    `json:"code"`
	PairPath    string    `json:"pair_path"`
	ExpiresAt   time.Time `json:"expires_at"`
	MaxAttempts int       `json:"max_attempts"`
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
}

type knockUse struct {
	Uses      int       `json:"uses"`
	ExpiresAt time.Time `json:"expires_at"`
}

type pairWindow struct {
	UserID, Username, Label string
	MaxDevices, Attempts    int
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

type Engine struct {
	secret      []byte
	statePath   string
	proxyPrefix *netip.Prefix
	now         func() time.Time
	onEvent     func(Event)

	mu          sync.Mutex
	blockAdmin  bool
	requireAppr bool
	maxDevices  int
	devices     map[string]*Device
	byTokenHash map[string]string
	knockUses   map[string]*knockUse
	pairings    map[string]*pairWindow
	rl          map[string]*rlState
}

func NewEngine(opts Options) (*Engine, error) {
	if len(opts.Secret) < 16 {
		return nil, errors.New("gate secret must be at least 16 bytes")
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
		now: nowFn, onEvent: opts.OnEvent, blockAdmin: opts.BlockAdminRoutes, requireAppr: opts.RequireAdminApproval, maxDevices: maxD,
		devices: map[string]*Device{}, byTokenHash: map[string]string{}, knockUses: map[string]*knockUse{}, pairings: map[string]*pairWindow{}, rl: map[string]*rlState{},
	}
	if opts.StatePath != "" {
		raw, err := os.ReadFile(opts.StatePath)
		if err == nil {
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

func (e *Engine) persistLocked(now time.Time) {
	if e.statePath == "" {
		return
	}
	for k, v := range e.knockUses {
		if !now.Before(v.ExpiresAt) {
			delete(e.knockUses, k)
		}
	}
	_ = os.MkdirAll(filepath.Dir(e.statePath), 0o750)
	if raw, err := json.MarshalIndent(persistedFile{Version: 2, Devices: e.devices, KnockUses: e.knockUses}, "", "  "); err == nil {
		tmp := e.statePath + ".tmp"
		if os.WriteFile(tmp, raw, 0o600) == nil {
			_ = os.Rename(tmp, e.statePath)
		}
	}
}

func (e *Engine) emit(ev Event) {
	if e.onEvent != nil {
		go e.onEvent(ev)
	}
}

func (e *Engine) Handler(upstream http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tokenHdr := strings.TrimSpace(r.Header.Get(HeaderGateToken))
		StripGateHeaders(r.Header)
		clientIP, proto := e.resolveClient(r)
		reqPath := r.URL.Path

		// 1. Revocable path-based stream passes (`/_gate/s/{dev}.{exp}.{mac}/stream/...`).
		if strings.HasPrefix(reqPath, "/_gate/s/") {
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

		// 2. Admission endpoints (`/_gate/knock/{token}`, `/_gate/pair`).
		if strings.HasPrefix(reqPath, "/_gate/") || reqPath == "/_gate" {
			if !e.allowRate(clientIP) {
				writeStealth404(w)
				return
			}
			if tok, ok := strings.CutPrefix(reqPath, "/_gate/knock/"); ok && tok != "" && !strings.Contains(tok, "/") {
				e.handleKnock(w, r, tok, clientIP, proto)
			} else if reqPath == "/_gate/pair" {
				e.handlePair(w, r, clientIP, proto)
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
		rawTok := tokenHdr
		if rawTok == "" {
			rawTok = readGateCookie(r)
		}
		devID := e.authToken(rawTok, clientIP)
		if devID == "" {
			writeStealth404(w)
			return
		}

		e.mu.Lock()
		blockAdmin := e.blockAdmin
		e.mu.Unlock()
		if blockAdmin && isAdminPath(cleanPath) {
			writeJSON(w, http.StatusForbidden, map[string]any{"status": 403, "detail": "admin routes are disabled on the public gate"})
			return
		}
		e.forward(w, r, upstream, devID, clientIP, proto)
	})
}

func (e *Engine) forward(w http.ResponseWriter, r *http.Request, upstream http.Handler, devID, clientIP, proto string) {
	r.Header.Set(HeaderGateStamp, SignForwardStamp(e.secret, r.Method, r.URL.Path, e.now().UTC().Unix(), devID, clientIP, proto))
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
		writeGateHTML(w, knockHTML, r.Method == http.MethodHead)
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
	ku := e.knockUses[claims.Nonce]
	if ku != nil && ku.Uses >= claims.MaxUses {
		e.mu.Unlock()
		writeStealth404(w)
		return
	}
	if ku == nil {
		ku = &knockUse{ExpiresAt: claims.ExpiresAt}
		e.knockUses[claims.Nonce] = ku
	}
	ku.Uses++
	_, ev := e.admitLocked(devID, rawTok, fallbackStr(trimStr(claims.Label, 64), "Admitted Browser"), claims.UserID, claims.Username, "browser", claims.RequireApproval, clientIP, r.UserAgent(), "knock", now)
	e.mu.Unlock()

	e.emit(ev)
	setGateCookie(w, proto == "https", rawTok)
	http.Redirect(w, r, SafeRedirectPath(claims.Redirect), http.StatusSeeOther)
}

func (e *Engine) handlePair(w http.ResponseWriter, r *http.Request, clientIP, proto string) {
	now := e.now().UTC()
	e.mu.Lock()
	e.prunePairingsLocked(now)
	open := len(e.pairings) > 0
	e.mu.Unlock()
	if !open {
		writeStealth404(w)
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		writeGateHTML(w, pairHTML, r.Method == http.MethodHead)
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
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid json"})
			return
		}
		codeRaw, devName = in.Code, in.DeviceName
	} else {
		if strings.EqualFold(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site")), "cross-site") || r.ParseForm() != nil {
			writeStealth404(w)
			return
		}
		codeRaw, devName = r.FormValue("code"), r.FormValue("device_name")
	}

	devID, rawTok, err := newDeviceCreds()
	if err != nil {
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	norm := NormalizePairingCode(codeRaw)
	var locked []Event
	var admitted *Device
	var ev Event
	var limitHit bool

	e.mu.Lock()
	e.prunePairingsLocked(now)
	win, ok := e.pairings[norm]
	if !ok {
		for k, wnd := range e.pairings {
			wnd.Attempts++
			if wnd.Attempts >= DefaultPairingMaxAttempts {
				delete(e.pairings, k)
				locked = append(locked, Event{Kind: "gate.pair_locked", UserID: wnd.UserID, Username: wnd.Username, ClientIP: clientIP, Detail: "pairing code burned after 5 failed attempts", Timestamp: now})
			}
		}
		e.mu.Unlock()
		for _, le := range locked {
			e.emit(le)
		}
		if isJSON {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "invalid or expired code"})
		} else {
			writeStealth404(w)
		}
		return
	}
	delete(e.pairings, norm)
	if win.MaxDevices > 0 && e.activeCountLocked(win.UserID) >= win.MaxDevices {
		limitHit = true
	} else {
		kind := "browser"
		if isJSON {
			kind = "app"
		}
		label := fallbackStr(trimStr(devName, 64), fallbackStr(win.Label, "Paired Device"))
		admitted, ev = e.admitLocked(devID, rawTok, label, win.UserID, win.Username, kind, e.requireAppr && !win.AdminApproved, clientIP, r.UserAgent(), "pairing code", now)
	}
	e.mu.Unlock()

	if limitHit {
		writeJSON(w, http.StatusForbidden, map[string]any{"error": "maximum admitted devices reached"})
		return
	}
	e.emit(ev)
	if isJSON {
		writeJSON(w, http.StatusCreated, map[string]any{"device_id": admitted.ID, "device_token": rawTok, "label": admitted.Label, "pending": admitted.Pending})
		return
	}
	setGateCookie(w, proto == "https", rawTok)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

func (e *Engine) admitLocked(id, rawTok, label, userID, username, kind string, pending bool, clientIP, ua, via string, now time.Time) (*Device, Event) {
	dev := &Device{
		ID: id, Label: label, UserID: userID, Username: username, Kind: kind,
		TokenHash: HashToken(rawTok), Pending: pending, CreatedAt: now, LastSeenAt: now,
		LastIP: clientIP, UserAgent: trimStr(ua, 180),
	}
	e.devices[id], e.byTokenHash[dev.TokenHash] = dev, id
	e.persistLocked(now)
	evKind := "gate.device_admitted"
	if pending {
		evKind = "gate.device_pending"
	}
	return dev, Event{Kind: evKind, DeviceID: id, Label: label, UserID: userID, Username: username, ClientIP: clientIP, Detail: fmt.Sprintf("admitted %s %q via %s", kind, label, via), Timestamp: now}
}

func (e *Engine) authToken(rawTok, clientIP string) string {
	if rawTok == "" {
		return ""
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	id, ok := e.byTokenHash[HashToken(rawTok)]
	if !ok || !e.touchLocked(id, clientIP) {
		return ""
	}
	return id
}

func (e *Engine) touchDevice(devID, clientIP string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.touchLocked(devID, clientIP)
}

func (e *Engine) touchLocked(devID, clientIP string) bool {
	dev := e.devices[devID]
	if dev == nil || !dev.Active() {
		return false
	}
	now := e.now().UTC()
	dirty := now.Sub(dev.LastSeenAt) > 5*time.Minute || (clientIP != "" && dev.LastIP != clientIP)
	dev.LastSeenAt = now
	if clientIP != "" {
		dev.LastIP = clientIP
	}
	if dirty {
		e.persistLocked(now)
	}
	return true
}

func (e *Engine) ControlHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(io.LimitReader(r.Body, 32<<10))
		if err != nil || !VerifyControl(e.secret, r.Method, r.URL.Path, r.Header.Get(HeaderGateCtrl), body, e.now().UTC()) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
			return
		}
		p := r.URL.Path
		switch {
		case r.Method == http.MethodGet && p == "/_gate_ctrl/status":
			writeJSON(w, http.StatusOK, e.Status())
		case r.Method == http.MethodGet && p == "/_gate_ctrl/devices":
			writeJSON(w, http.StatusOK, map[string]any{"devices": e.ListDevices(r.URL.Query().Get("user_id"))})
		case r.Method == http.MethodPost && strings.HasPrefix(p, "/_gate_ctrl/devices/") && strings.HasSuffix(p, "/approve"):
			id := strings.TrimSuffix(strings.TrimPrefix(p, "/_gate_ctrl/devices/"), "/approve")
			if err := e.ApproveDevice(id); err != nil {
				writeJSON(w, http.StatusNotFound, map[string]any{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case r.Method == http.MethodDelete && strings.HasPrefix(p, "/_gate_ctrl/devices/"):
			if err := e.RevokeDevice(strings.TrimPrefix(p, "/_gate_ctrl/devices/"), r.URL.Query().Get("reason")); err != nil {
				writeJSON(w, http.StatusNotFound, map[string]any{"error": err.Error()})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		case r.Method == http.MethodPost && p == "/_gate_ctrl/pair":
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
		case r.Method == http.MethodPut && p == "/_gate_ctrl/config":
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

func (e *Engine) Status() Status {
	now := e.now().UTC()
	e.mu.Lock()
	defer e.mu.Unlock()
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
	e.mu.Lock()
	defer e.mu.Unlock()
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
	dev.Pending = false
	e.persistLocked(now)
	cp := *dev
	e.mu.Unlock()
	e.emit(Event{Kind: "gate.device_approved", DeviceID: cp.ID, Label: cp.Label, UserID: cp.UserID, Username: cp.Username, ClientIP: cp.LastIP, Detail: fmt.Sprintf("approved device %q", cp.Label), Timestamp: now})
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
		t := now
		dev.RevokedAt, dev.RevokeReason, dev.Pending = &t, reason, false
		e.persistLocked(now)
	}
	cp := *dev
	e.mu.Unlock()
	e.emit(Event{Kind: "gate.device_revoked", DeviceID: cp.ID, Label: cp.Label, UserID: cp.UserID, Username: cp.Username, ClientIP: cp.LastIP, Detail: reason, Timestamp: now})
	return nil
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
	e.prunePairingsLocked(now)
	maxD := req.MaxDevices
	if maxD <= 0 {
		maxD = e.maxDevices
	}
	if maxD > 0 && e.activeCountLocked(uid) >= maxD {
		e.mu.Unlock()
		return OpenPairResponse{}, ErrDeviceLimitReached
	}
	for k, w := range e.pairings {
		if w.UserID == uid {
			delete(e.pairings, k)
		}
	}
	exp := now.Add(ttl)
	e.pairings[NormalizePairingCode(code)] = &pairWindow{UserID: uid, Username: strings.TrimSpace(req.Username), Label: trimStr(req.Label, 64), MaxDevices: maxD, AdminApproved: req.AdminApproved, ExpiresAt: exp}
	e.mu.Unlock()
	return OpenPairResponse{Code: code, PairPath: "/_gate/pair", ExpiresAt: exp, MaxAttempts: DefaultPairingMaxAttempts}, nil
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
		if !now.Before(w.ExpiresAt) || w.Attempts >= DefaultPairingMaxAttempts {
			delete(e.pairings, k)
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

func StripGateHeaders(h http.Header) {
	for k := range h {
		if strings.HasPrefix(strings.ToLower(k), "x-lune-gate-") {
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

func readGateCookie(r *http.Request) string {
	for _, n := range []string{CookieNameSecure, CookieNamePlain} {
		if c, err := r.Cookie(n); err == nil && c.Value != "" {
			return c.Value
		}
	}
	return ""
}

func setGateCookie(w http.ResponseWriter, secure bool, rawToken string) {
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

func writeStealth404(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte("not found\n"))
}

func writeGateHTML(w http.ResponseWriter, body string, headOnly bool) {
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", gateCSP)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	w.WriteHeader(http.StatusOK)
	if !headOnly {
		_, _ = io.WriteString(w, body)
	}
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
