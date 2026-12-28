package security

import (
	"context"
	"fmt"
	"hash/fnv"
	"log/slog"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	guardShards              = 64
	guardMaxPerShard         = 256 // 64 * 256 = 16,384 tracked IPs max
	strikeWindow             = 10 * time.Minute
	strikeBanLimit           = 15
	expiredSessionGraceLimit = 50
	baseAutoBanTTL           = 15 * time.Minute
	maxAutoBanTTL            = 24 * time.Hour
	publicRatePerSec         = 15.0
	publicBurst              = 30.0
	authedRatePerSec         = 60.0
	authedBurst              = 150.0
)

// IPBan describes an active automatic or manual IP ban.
type IPBan struct {
	IP        string     `json:"ip"`
	Reason    string     `json:"reason"`
	Strikes   int        `json:"strikes"`
	BannedAt  time.Time  `json:"banned_at"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	Permanent bool       `json:"permanent"`
}

// tokenBucket is one rate-limit allowance. The zero value is a full bucket.
type tokenBucket struct {
	tokens     float64
	lastRefill time.Time
}

// take refills the bucket for the time passed and spends one token. When none is left it reports
// how long until there is.
func (b *tokenBucket) take(now time.Time, rate, burst float64) (bool, time.Duration) {
	if b.lastRefill.IsZero() {
		b.tokens = burst
		b.lastRefill = now
	} else if elapsed := now.Sub(b.lastRefill).Seconds(); elapsed > 0 {
		b.tokens = min(b.tokens+elapsed*rate, burst)
		b.lastRefill = now
	}
	if b.tokens < 1.0 {
		return false, time.Duration((1.0 - b.tokens) / rate * float64(time.Second))
	}
	b.tokens -= 1.0
	return true, 0
}

type ipEntry struct {
	// Anonymous and signed-in requests from one address have separate allowances. Sharing one
	// meant a page load before sign-in left the new session with at most the anonymous burst, so
	// the first screen of posters was refused, and any anonymous request cut it back again.
	public            tokenBucket
	authed            tokenBucket
	strikes           int
	firstStrike       time.Time
	expiredGrace      int
	firstExpiredGrace time.Time
	banCount          int
	bannedAt          time.Time
	bannedTill        time.Time
	permanent         bool
	banReason         string
	lastSeen          time.Time
}

type guardShard struct {
	mu      sync.Mutex
	entries map[string]*ipEntry
}

// ExternalIPBlocker checks whether an IP address is blocked by an external
// threat-intelligence source such as CrowdSec LAPI.
type ExternalIPBlocker interface {
	IsBlocked(addr netip.Addr) bool
}

// EdgeGuard provides low-overhead sharded per-IP rate limiting, automatic temporary
// IP banning for abusive scanners/forged tokens, and manual CIDR allowlist/blocklist enforcement.
type EdgeGuard struct {
	shards [guardShards]guardShard
	now    func() time.Time

	listMu    sync.RWMutex
	allowlist []netip.Prefix
	blocklist []netip.Prefix

	extMu      sync.RWMutex
	extBlocker ExternalIPBlocker

	onBanMu sync.RWMutex
	onBan   func(ip, reason string, dur time.Duration, permanent bool)
	onUnban func(ip string)
}

// NewEdgeGuard constructs a new EdgeGuard with default thresholds.
func NewEdgeGuard() *EdgeGuard {
	return NewEdgeGuardWithClock(time.Now)
}

// NewEdgeGuardWithClock constructs an EdgeGuard using a custom clock (useful for tests).
func NewEdgeGuardWithClock(now func() time.Time) *EdgeGuard {
	g := &EdgeGuard{now: now}
	for i := range g.shards {
		g.shards[i].entries = make(map[string]*ipEntry)
	}
	return g
}

// SetOnBan registers a callback invoked whenever an IP is automatically or manually banned.
func (g *EdgeGuard) SetOnBan(fn func(ip, reason string, dur time.Duration, permanent bool)) {
	g.onBanMu.Lock()
	g.onBan = fn
	g.onBanMu.Unlock()
}

// SetOnUnban registers a callback invoked whenever an IP ban is manually removed.
func (g *EdgeGuard) SetOnUnban(fn func(ip string)) {
	g.onBanMu.Lock()
	g.onUnban = fn
	g.onBanMu.Unlock()
}

// LoadBans hydrates previously persisted bans into memory at startup without triggering onBan callbacks.
func (g *EdgeGuard) LoadBans(bans []IPBan) {
	now := g.now()
	for _, b := range bans {
		if !b.Permanent && (b.ExpiresAt == nil || !now.Before(*b.ExpiresAt)) {
			continue
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(b.IP))
		if err != nil {
			continue
		}
		ipStr := addr.Unmap().String()
		sh := g.shardFor(ipStr)
		sh.mu.Lock()
		e := &ipEntry{
			lastSeen:  now,
			bannedAt:  b.BannedAt,
			banReason: b.Reason,
			permanent: b.Permanent,
		}
		if !b.Permanent && b.ExpiresAt != nil {
			e.bannedTill = *b.ExpiresAt
		}
		sh.entries[ipStr] = e
		sh.mu.Unlock()
	}
}

// UpdateLists atomically replaces the manual IP allowlist and blocklist CIDRs.
func (g *EdgeGuard) UpdateLists(allowlist, blocklist []netip.Prefix) {
	var allowCopy, blockCopy []netip.Prefix
	if len(allowlist) > 0 {
		allowCopy = make([]netip.Prefix, len(allowlist))
		copy(allowCopy, allowlist)
	}
	if len(blocklist) > 0 {
		blockCopy = make([]netip.Prefix, len(blocklist))
		copy(blockCopy, blocklist)
	}
	g.listMu.Lock()
	g.allowlist = allowCopy
	g.blocklist = blockCopy
	g.listMu.Unlock()
}

// IsAllowlisted reports whether addr matches the configured manual IP allowlist.
func (g *EdgeGuard) IsAllowlisted(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	g.listMu.RLock()
	defer g.listMu.RUnlock()
	for _, p := range g.allowlist {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// IsBlocklisted reports whether addr matches the configured manual IP blocklist.
func (g *EdgeGuard) IsBlocklisted(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	g.listMu.RLock()
	defer g.listMu.RUnlock()
	for _, p := range g.blocklist {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// SetExternalBlocker registers (or clears, when nil) an external IP blocker such as CrowdSec.
func (g *EdgeGuard) SetExternalBlocker(b ExternalIPBlocker) {
	g.extMu.Lock()
	g.extBlocker = b
	g.extMu.Unlock()
}

func (g *EdgeGuard) isExternallyBlocked(addr netip.Addr) bool {
	if !addr.IsValid() || addr.IsLoopback() {
		return false
	}
	g.extMu.RLock()
	b := g.extBlocker
	g.extMu.RUnlock()
	if b == nil {
		return false
	}
	return b.IsBlocked(addr)
}

// IsPreTLSBlocked reports whether a raw TCP peer should be dropped before TLS handshake
// (manually blocklisted or externally blocked by CrowdSec, excluding loopback and allowlisted IPs).
func (g *EdgeGuard) IsPreTLSBlocked(addr netip.Addr) bool {
	if g == nil || !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || g.IsAllowlisted(addr) {
		return false
	}
	return g.IsBlocklisted(addr) || g.isExternallyBlocked(addr)
}

// CheckRequest evaluates allowlist, blocklist, external blocker, active bans, and token-bucket rate limits.
// Returns (allowed, statusCode, retryAfter).
func (g *EdgeGuard) CheckRequest(addr netip.Addr, authenticated, bypassRateLimit bool) (bool, int, time.Duration) {
	if !addr.IsValid() {
		return true, 0, 0
	}
	addr = addr.Unmap()
	if g.IsAllowlisted(addr) {
		return true, 0, 0
	}
	if g.IsBlocklisted(addr) || g.isExternallyBlocked(addr) {
		return false, http.StatusForbidden, 0
	}

	ip := addr.String()
	sh := g.shardFor(ip)
	now := g.now()

	sh.mu.Lock()
	defer sh.mu.Unlock()

	e, ok := sh.entries[ip]
	if ok {
		if e.permanent {
			return false, http.StatusForbidden, 0
		}
		if now.Before(e.bannedTill) {
			return false, http.StatusTooManyRequests, e.bannedTill.Sub(now)
		}
	}

	if bypassRateLimit {
		if ok {
			e.lastSeen = now
		}
		return true, 0, 0
	}

	if !ok {
		if len(sh.entries) >= guardMaxPerShard {
			evictOldestEntryLocked(sh.entries, now)
		}
		e = &ipEntry{}
		sh.entries[ip] = e
	}
	e.lastSeen = now

	bucket, rate, burst := &e.public, publicRatePerSec, publicBurst
	if authenticated {
		bucket, rate, burst = &e.authed, authedRatePerSec, authedBurst
	}
	if allowed, wait := bucket.take(now, rate, burst); !allowed {
		return false, http.StatusTooManyRequests, max(wait, time.Second)
	}
	return true, 0, 0
}

// RecordAbuse adds weighted abuse strikes for ip and automatically bans the IP if it crosses the threshold.
func (g *EdgeGuard) RecordAbuse(ip, reason string, weight int) bool {
	if ip == "" || weight <= 0 {
		return false
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if g.IsAllowlisted(addr) || addr.IsLoopback() {
		return false
	}

	ipStr := addr.String()
	sh := g.shardFor(ipStr)
	now := g.now()

	var banned bool
	var banDur time.Duration

	sh.mu.Lock()
	e, ok := sh.entries[ipStr]
	if !ok {
		if len(sh.entries) >= guardMaxPerShard {
			evictOldestEntryLocked(sh.entries, now)
		}
		e = &ipEntry{
			firstStrike: now,
			lastSeen:    now,
		}
		sh.entries[ipStr] = e
	}
	e.lastSeen = now

	if e.permanent || now.Before(e.bannedTill) {
		sh.mu.Unlock()
		return false
	}

	if e.firstStrike.IsZero() || now.Sub(e.firstStrike) > strikeWindow {
		e.strikes = 0
		e.firstStrike = now
	}
	e.strikes += weight

	if e.strikes >= strikeBanLimit {
		e.banCount++
		banDur = baseAutoBanTTL << min(e.banCount-1, 6)
		if banDur > maxAutoBanTTL {
			banDur = maxAutoBanTTL
		}
		e.bannedAt = now
		e.bannedTill = now.Add(banDur)
		e.banReason = reason
		e.strikes = 0
		e.firstStrike = now
		banned = true
	}
	sh.mu.Unlock()

	if banned {
		g.notifyBan(ipStr, reason, banDur, false)
	}
	return banned
}

// BanIP manually bans an IP address for dur (or permanently if dur <= 0).
func (g *EdgeGuard) BanIP(ip, reason string, dur time.Duration) error {
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return fmt.Errorf("invalid IP address %q: %w", ip, err)
	}
	addr = addr.Unmap()
	ipStr := addr.String()
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "manual admin ban"
	}

	sh := g.shardFor(ipStr)
	now := g.now()
	permanent := dur <= 0

	sh.mu.Lock()
	e, ok := sh.entries[ipStr]
	if !ok {
		if len(sh.entries) >= guardMaxPerShard {
			evictOldestEntryLocked(sh.entries, now)
		}
		e = &ipEntry{}
		sh.entries[ipStr] = e
	}
	e.lastSeen = now
	e.bannedAt = now
	e.banReason = reason
	e.permanent = permanent
	if permanent {
		e.bannedTill = time.Time{}
	} else {
		e.bannedTill = now.Add(dur)
	}
	sh.mu.Unlock()

	g.notifyBan(ipStr, reason, dur, permanent)
	return nil
}

// UnbanIP clears any active automatic or manual ban for ip.
func (g *EdgeGuard) UnbanIP(ip string) bool {
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	ipStr := addr.Unmap().String()
	sh := g.shardFor(ipStr)
	sh.mu.Lock()
	var wasBanned bool
	if e, ok := sh.entries[ipStr]; ok {
		wasBanned = e.permanent || g.now().Before(e.bannedTill)
		e.permanent = false
		e.bannedTill = time.Time{}
		e.banReason = ""
		e.strikes = 0
		e.expiredGrace = 0
		e.firstExpiredGrace = time.Time{}
		e.banCount = 0
	}
	sh.mu.Unlock()

	g.onBanMu.RLock()
	fn := g.onUnban
	g.onBanMu.RUnlock()
	if fn != nil {
		fn(ipStr)
	}
	return wasBanned
}

// ListBans returns all currently active IP bans sorted by most recent first.
func (g *EdgeGuard) ListBans() []IPBan {
	now := g.now()
	out := make([]IPBan, 0)
	for i := range g.shards {
		sh := &g.shards[i]
		sh.mu.Lock()
		for ip, e := range sh.entries {
			if e.permanent || now.Before(e.bannedTill) {
				ban := IPBan{
					IP:        ip,
					Reason:    e.banReason,
					Strikes:   e.strikes,
					BannedAt:  e.bannedAt.UTC(),
					Permanent: e.permanent,
				}
				if !e.permanent {
					exp := e.bannedTill.UTC()
					ban.ExpiresAt = &exp
				}
				out = append(out, ban)
			}
		}
		sh.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].BannedAt.After(out[j].BannedAt)
	})
	return out
}

func (g *EdgeGuard) notifyBan(ip, reason string, dur time.Duration, permanent bool) {
	g.onBanMu.RLock()
	fn := g.onBan
	g.onBanMu.RUnlock()
	if fn != nil {
		fn(ip, reason, dur, permanent)
	}
}

func (g *EdgeGuard) hasOnBan() bool {
	g.onBanMu.RLock()
	has := g.onBan != nil
	g.onBanMu.RUnlock()
	return has
}

// allowExpiredSessionGrace consumes one unit from ip's per-window grace budget for recognized
// expired/revoked session 401s. It returns true while within expiredSessionGraceLimit so waking
// multi-tab browsers are never auto-banned, then false if a client keeps replaying a dead token
// past the burst so abuse strikes resume.
func (g *EdgeGuard) allowExpiredSessionGrace(ip string) bool {
	if ip == "" {
		return false
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if g.IsAllowlisted(addr) || addr.IsLoopback() {
		return true
	}
	ipStr := addr.String()
	sh := g.shardFor(ipStr)
	now := g.now()

	sh.mu.Lock()
	defer sh.mu.Unlock()
	e, ok := sh.entries[ipStr]
	if !ok {
		if len(sh.entries) >= guardMaxPerShard {
			evictOldestEntryLocked(sh.entries, now)
		}
		e = &ipEntry{lastSeen: now}
		sh.entries[ipStr] = e
	}
	e.lastSeen = now
	if e.firstExpiredGrace.IsZero() || now.Sub(e.firstExpiredGrace) > strikeWindow {
		e.expiredGrace = 0
		e.firstExpiredGrace = now
	}
	if e.expiredGrace >= expiredSessionGraceLimit {
		return false
	}
	e.expiredGrace++
	return true
}

func (g *EdgeGuard) shardFor(ip string) *guardShard {
	h := fnv.New32a()
	_, _ = h.Write([]byte(ip))
	return &g.shards[h.Sum32()%guardShards]
}

func evictOldestEntryLocked(entries map[string]*ipEntry, now time.Time) {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, e := range entries {
		// Prefer never evicting active bans when non-banned entries exist.
		if e.permanent || now.Before(e.bannedTill) {
			continue
		}
		if first || e.lastSeen.Before(oldestTime) {
			oldestKey = k
			oldestTime = e.lastSeen
			first = false
		}
	}
	if !first {
		delete(entries, oldestKey)
		return
	}
	// Fallback when every slot in the shard holds an active ban: evict the soonest-expiring
	// temporary ban so shard memory stays bounded under distributed botnet probing while
	// still preserving permanent manual bans.
	var soonestKey string
	var soonestExp time.Time
	foundTemp := false
	for k, e := range entries {
		if e.permanent {
			continue
		}
		if !foundTemp || e.bannedTill.Before(soonestExp) {
			soonestKey = k
			soonestExp = e.bannedTill
			foundTemp = true
		}
	}
	if foundTemp {
		delete(entries, soonestKey)
	}
}

// IsPrivateOrLocalIP reports whether addr is loopback, RFC1918 private, IPv6 ULA,
// link-local, or Tailscale CGNAT (100.64.0.0/10).
func IsPrivateOrLocalIP(addr netip.Addr) bool {
	if !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() {
		return true
	}
	tailscaleCGNAT := netip.MustParsePrefix("100.64.0.0/10")
	return tailscaleCGNAT.Contains(addr)
}

type staleSessionKey struct{}
type expiredSessionKey struct{}

// MarkStaleStreamSession tells EdgeGuardMiddleware that a 401/403 on a /stream/ request came
// from a validly signed token whose playback session was stopped or replaced (for example by a
// second tab on the same item). That is a client lagging behind the server, not token forgery,
// so it must not accrue abuse strikes.
func MarkStaleStreamSession(r *http.Request) {
	if flag, ok := r.Context().Value(staleSessionKey{}).(*atomic.Bool); ok {
		flag.Store(true)
	}
}

// WithExpiredSession marks ctx as carrying a recognized expired or revoked session token
// (as opposed to an unknown, forged, or missing credential). EdgeGuardMiddleware skips
// unauthenticated API probing strikes for such requests so a stale browser tab waking up
// after session expiry cannot auto-ban its user's IP.
func WithExpiredSession(ctx context.Context) context.Context {
	return context.WithValue(ctx, expiredSessionKey{}, true)
}

// IsExpiredSession reports whether ctx was marked with WithExpiredSession.
func IsExpiredSession(ctx context.Context) bool {
	v, _ := ctx.Value(expiredSessionKey{}).(bool)
	return v
}

type statusCaptureWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusCaptureWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusCaptureWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusCaptureWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

// IsBlocked reports whether addr is blocklisted or currently banned, without touching its rate
// limit bucket. It is cheap, so it can run before work such as session lookups.
func (g *EdgeGuard) IsBlocked(addr netip.Addr) (bool, int, time.Duration) {
	if !addr.IsValid() {
		return false, 0, 0
	}
	addr = addr.Unmap()
	if g.IsAllowlisted(addr) {
		return false, 0, 0
	}
	if g.IsBlocklisted(addr) || g.isExternallyBlocked(addr) {
		return true, http.StatusForbidden, 0
	}
	ip := addr.String()
	sh := g.shardFor(ip)
	now := g.now()
	sh.mu.Lock()
	defer sh.mu.Unlock()
	if e, ok := sh.entries[ip]; ok {
		if e.permanent {
			return true, http.StatusForbidden, 0
		}
		if now.Before(e.bannedTill) {
			return true, http.StatusTooManyRequests, e.bannedTill.Sub(now)
		}
	}
	return false, 0, 0
}

func wantsHTMLRejection(r *http.Request) bool {
	if r == nil || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		return false
	}
	p := r.URL.Path
	if p == "/api" || strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/stream/") ||
		strings.HasPrefix(p, "/assets/") || strings.HasPrefix(p, "/_internal/") ||
		strings.HasPrefix(p, "/_airlock/") || p == "/healthz" || strings.HasPrefix(p, "/openapi.") {
		return false
	}
	return strings.Contains(strings.ToLower(r.Header.Get("Accept")), "text/html")
}

func formatRetryWait(d time.Duration) string {
	secs := int(d.Seconds())
	if secs <= 0 {
		return "a moment"
	}
	if secs < 60 {
		if secs == 1 {
			return "1 second"
		}
		return fmt.Sprintf("%d seconds", secs)
	}
	mins := (secs + 59) / 60
	if mins < 60 {
		if mins == 1 {
			return "1 minute"
		}
		return fmt.Sprintf("%d minutes", mins)
	}
	hours := (mins + 59) / 60
	if hours == 1 {
		return "1 hour"
	}
	return fmt.Sprintf("%d hours", hours)
}

// Generic, unbranded HTML 429 page for browser navigations. Intentionally omits any server name,
// branding, or internal details so error responses never fingerprint the host.
const rateLimitHTMLTemplate = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Too Many Requests</title><style>:root{color-scheme:dark light;--bg:#09090b;--card:#141417;--border:rgba(255,255,255,.1);--fg:#f5f5f7;--muted:#a1a1a6}@media(prefers-color-scheme:light){:root{--bg:#f5f5f7;--card:#fff;--border:rgba(0,0,0,.1);--fg:#1d1d1f;--muted:#515154}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);color:var(--fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}.c{width:100%%;max-width:400px;background:var(--card);border:1px solid var(--border);border-radius:16px;padding:28px 24px;text-align:center}h1{margin:0 0 8px;font-size:18px;font-weight:600;letter-spacing:-.01em}p{margin:0;font-size:14px;line-height:1.5;color:var(--muted)}</style></head><body><main class="c"><h1>Too many requests</h1><p>Please wait %s and try again.</p></main></body></html>`

func writeGuardRejection(w http.ResponseWriter, r *http.Request, status int, retryAfter time.Duration) {
	if retryAfter > 0 {
		secs := int(retryAfter.Seconds())
		if secs < 1 {
			secs = 1
		}
		w.Header().Set("Retry-After", strconv.Itoa(secs))
	}
	if status == http.StatusTooManyRequests && wantsHTMLRejection(r) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		if r.Method != http.MethodHead {
			_, _ = fmt.Fprintf(w, rateLimitHTMLTemplate, formatRetryWait(retryAfter))
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status == http.StatusForbidden {
		_, _ = w.Write([]byte(`{"status":403,"title":"Forbidden","detail":"access denied"}`))
	} else {
		_, _ = w.Write([]byte(`{"status":429,"title":"Too Many Requests","detail":"rate limit exceeded"}`))
	}
}

// EdgeBanMiddleware rejects blocklisted and banned IPs before any further work (such as
// resolving a session) is done for them.
func EdgeBanMiddleware(guard *EdgeGuard, resolver *ClientIPResolver) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if guard == nil {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if blocked, status, retryAfter := guard.IsBlocked(resolver.Resolve(r)); blocked {
				writeGuardRejection(w, r, status, retryAfter)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// EdgeGuardMiddleware enforces allowlist/blocklist, per-IP rate limits, and
// automatic strike recording for forged stream tokens and API scanning.
//
// authenticated reports whether the request carried a valid session; only those get the higher
// authenticated rate limit. Merely sending an Authorization header or cookie does not count, or
// any client could claim the larger allowance with a made-up token. It must therefore run after
// the session has been resolved. A nil authenticated treats every request as anonymous.
func EdgeGuardMiddleware(guard *EdgeGuard, resolver *ClientIPResolver, logger *slog.Logger, authenticated func(*http.Request) bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		if guard == nil {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			addr := resolver.Resolve(r)
			path := r.URL.Path
			isStream := strings.HasPrefix(path, "/stream/")
			isAsset := strings.HasPrefix(path, "/assets/")
			hasCreds := authenticated != nil && authenticated(r)

			allowed, status, retryAfter := guard.CheckRequest(addr, hasCreds, isStream)
			if !allowed {
				writeGuardRejection(w, r, status, retryAfter)
				return
			}

			sw := &statusCaptureWriter{ResponseWriter: w}
			var staleSession atomic.Bool
			r = r.WithContext(context.WithValue(r.Context(), staleSessionKey{}, &staleSession))
			next.ServeHTTP(sw, r)

			code := sw.status
			if code == 0 {
				code = http.StatusOK
			}

			// Accrue abuse strikes for forged stream tokens or unauthenticated API/asset scanning.
			if addr.IsValid() {
				ipStr := addr.Unmap().String()
				logBan := logger != nil && !guard.hasOnBan()
				if isStream && (code == http.StatusUnauthorized || code == http.StatusForbidden) && !staleSession.Load() {
					if guard.RecordAbuse(ipStr, "invalid stream token", 3) && logBan {
						logger.Warn("security.ip_banned", "ip", ipStr, "reason", "invalid stream token")
					}
				} else if !hasCreds && strings.HasPrefix(path, "/api/") && (code == http.StatusNotFound || code == http.StatusUnauthorized) {
					// Only 401s can be excused as normal sign-in/expiry traffic; 404 probing is never exempt.
					// Ignore the initial session probe (/api/v1/auth/me) and a bounded per-window burst of
					// 401s from recognized expired/revoked sessions (stale tabs waking up after expiry).
					exempt := code == http.StatusUnauthorized &&
						(path == "/api/v1/auth/me" || (IsExpiredSession(r.Context()) && guard.allowExpiredSessionGrace(ipStr)))
					if !exempt {
						if guard.RecordAbuse(ipStr, "unauthenticated api probing", 1) && logBan {
							logger.Warn("security.ip_banned", "ip", ipStr, "reason", "unauthenticated api probing")
						}
					}
				} else if !hasCreds && isAsset && code == http.StatusNotFound {
					if guard.RecordAbuse(ipStr, "unauthenticated asset probing", 1) && logBan {
						logger.Warn("security.ip_banned", "ip", ipStr, "reason", "unauthenticated asset probing")
					}
				}
			}
		})
	}
}
