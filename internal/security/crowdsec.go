package security

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/LuneServer/lune/internal/urlredact"
)

const (
	defaultCrowdSecPollInterval = 15 * time.Second
	maxCrowdSecBackoff          = 2 * time.Minute
	crowdSecRequestTimeout      = 15 * time.Second
	crowdSecMaxResponseBytes    = 32 << 20 // 32 MiB cap on LAPI stream responses
	maxCrowdSecIPs              = 250000
	maxCrowdSecRanges           = 50000
)

// CrowdSecConfig configures the native CrowdSec LAPI bouncer.
type CrowdSecConfig struct {
	Enabled bool
	URL     string
	APIKey  string
}

// CrowdSecStatus reports live telemetry for the CrowdSec LAPI bouncer.
type CrowdSecStatus struct {
	Enabled       bool       `json:"enabled"`
	Connected     bool       `json:"connected"`
	BlockedIPs    int        `json:"blocked_ips"`
	BlockedRanges int        `json:"blocked_ranges"`
	BlockedTotal  int        `json:"blocked_total"`
	BlockedHits   int64      `json:"blocked_hits"`
	LastSyncAt    *time.Time `json:"last_sync_at,omitempty"`
	LastError     string     `json:"last_error,omitempty"`
}

type crowdsecRange struct {
	prefix    netip.Prefix
	expiresAt time.Time
}

type crowdsecStreamResponse struct {
	New     []crowdsecDecision `json:"new"`
	Deleted []crowdsecDecision `json:"deleted"`
}

type crowdsecDecision struct {
	ID        int64  `json:"id"`
	Origin    string `json:"origin"`
	Type      string `json:"type"`
	Scope     string `json:"scope"`
	Value     string `json:"value"`
	Duration  string `json:"duration"`
	Until     string `json:"until"`
	Scenario  string `json:"scenario"`
	Simulated bool   `json:"simulated"`
}

// CrowdSecBouncer streams IP/CIDR ban decisions from a CrowdSec Local API (LAPI)
// instance with zero external dependencies and enforces them in O(1) memory lookups.
// When disabled, it runs zero background goroutines and holds no decision tables.
type CrowdSecBouncer struct {
	parentCtx    context.Context
	logger       *slog.Logger
	userAgent    string
	httpClient   *http.Client
	pollInterval time.Duration
	now          func() time.Time

	ctrlMu sync.Mutex
	cfg    CrowdSecConfig
	cancel context.CancelFunc
	done   chan struct{}

	dataMu     sync.RWMutex
	enabled    bool
	connected  bool
	lastSyncAt *time.Time
	lastError  string
	ips        map[netip.Addr]time.Time
	ranges     map[netip.Prefix]time.Time
	rangeSlice []crowdsecRange

	blockedHits atomic.Int64
}

// NewCrowdSecBouncer constructs a stopped CrowdSecBouncer bound to parentCtx.
// Call Configure to activate streaming when enabled.
func NewCrowdSecBouncer(parentCtx context.Context, version string, logger *slog.Logger) *CrowdSecBouncer {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ua := "lune-crowdsec-bouncer"
	if v := strings.TrimSpace(version); v != "" {
		ua += "/" + v
	}
	return &CrowdSecBouncer{
		parentCtx:    parentCtx,
		logger:       logger,
		userAgent:    ua,
		httpClient:   newCrowdSecHTTPClient(crowdSecRequestTimeout),
		pollInterval: defaultCrowdSecPollInterval,
		now:          time.Now,
	}
}

func newCrowdSecHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout: timeout,
		// Do not follow redirects so the X-Api-Key header is never forwarded elsewhere.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// Configure atomically updates CrowdSec settings and starts, restarts, or stops
// the background LAPI stream poller as needed.
func (b *CrowdSecBouncer) Configure(cfg CrowdSecConfig) {
	if b == nil {
		return
	}
	cfg.URL = strings.TrimRight(strings.TrimSpace(cfg.URL), "/")
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)
	active := cfg.Enabled && cfg.URL != "" && cfg.APIKey != ""

	b.ctrlMu.Lock()
	if active && b.cfg == cfg && b.cancel != nil {
		b.ctrlMu.Unlock()
		return
	}
	prevCancel := b.cancel
	prevDone := b.done
	b.cancel = nil
	b.done = nil
	b.cfg = cfg

	var runCtx context.Context
	var runDone chan struct{}
	if active {
		runCtx, b.cancel = context.WithCancel(b.parentCtx)
		runDone = make(chan struct{})
		b.done = runDone
	}
	b.ctrlMu.Unlock()

	if prevCancel != nil {
		prevCancel()
		if prevDone != nil {
			<-prevDone
		}
	}

	b.dataMu.Lock()
	b.enabled = active
	b.connected = false
	b.lastError = ""
	b.lastSyncAt = nil
	b.ips = nil
	b.ranges = nil
	b.rangeSlice = nil
	b.dataMu.Unlock()

	if !active {
		return
	}

	go b.runLoop(runCtx, runDone, cfg)
}

// Close stops any active background poller and releases memory.
func (b *CrowdSecBouncer) Close() {
	if b == nil {
		return
	}
	b.Configure(CrowdSecConfig{})
}

// IsBlocked reports whether addr currently matches an active CrowdSec ban decision.
func (b *CrowdSecBouncer) IsBlocked(addr netip.Addr) bool {
	if b == nil || !addr.IsValid() {
		return false
	}
	addr = addr.Unmap()
	if addr.IsLoopback() || addr.IsUnspecified() {
		return false
	}

	now := b.now()
	b.dataMu.RLock()
	if !b.enabled || (len(b.ips) == 0 && len(b.rangeSlice) == 0) {
		b.dataMu.RUnlock()
		return false
	}
	if exp, ok := b.ips[addr]; ok && now.Before(exp) {
		b.dataMu.RUnlock()
		b.blockedHits.Add(1)
		return true
	}
	for _, r := range b.rangeSlice {
		if now.Before(r.expiresAt) && r.prefix.Contains(addr) {
			b.dataMu.RUnlock()
			b.blockedHits.Add(1)
			return true
		}
	}
	b.dataMu.RUnlock()
	return false
}

// Status returns a snapshot of the bouncer's current connectivity and active decision counts.
func (b *CrowdSecBouncer) Status() CrowdSecStatus {
	if b == nil {
		return CrowdSecStatus{}
	}
	now := b.now()
	b.dataMu.RLock()
	defer b.dataMu.RUnlock()

	activeIPs := 0
	for _, exp := range b.ips {
		if now.Before(exp) {
			activeIPs++
		}
	}
	activeRanges := 0
	for _, r := range b.rangeSlice {
		if now.Before(r.expiresAt) {
			activeRanges++
		}
	}
	var lastSync *time.Time
	if b.lastSyncAt != nil {
		t := b.lastSyncAt.UTC()
		lastSync = &t
	}
	return CrowdSecStatus{
		Enabled:       b.enabled,
		Connected:     b.connected,
		BlockedIPs:    activeIPs,
		BlockedRanges: activeRanges,
		BlockedTotal:  activeIPs + activeRanges,
		BlockedHits:   b.blockedHits.Load(),
		LastSyncAt:    lastSync,
		LastError:     b.lastError,
	}
}

func (b *CrowdSecBouncer) runLoop(ctx context.Context, done chan struct{}, cfg CrowdSecConfig) {
	defer close(done)

	startup := true
	backoff := b.pollInterval
	if backoff <= 0 {
		backoff = defaultCrowdSecPollInterval
	}

	for {
		err := b.syncOnce(ctx, cfg, startup)
		if err == nil {
			startup = false
			backoff = b.pollInterval
			if backoff <= 0 {
				backoff = defaultCrowdSecPollInterval
			}
		} else if !errors.Is(err, context.Canceled) {
			// Force a clean full snapshot after any failed sync so no deltas are missed.
			startup = true
			if b.logger != nil {
				b.logger.Warn("crowdsec lapi sync failed", "url", cfg.URL, "error", err)
			}
			backoff *= 2
			if backoff > maxCrowdSecBackoff {
				backoff = maxCrowdSecBackoff
			}
		}

		wait := b.pollInterval
		if err != nil {
			wait = backoff
		}
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

func (b *CrowdSecBouncer) syncOnce(ctx context.Context, cfg CrowdSecConfig, startup bool) error {
	endpoint := cfg.URL + "/v1/decisions/stream?scopes=ip,range&startup="
	if startup {
		endpoint += "true"
	} else {
		endpoint += "false"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		err = urlredact.Query(err)
		b.recordError(err.Error())
		return err
	}
	req.Header.Set("X-Api-Key", cfg.APIKey)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", b.userAgent)

	resp, err := b.httpClient.Do(req)
	if err != nil {
		err = urlredact.Query(err)
		b.recordError(fmt.Sprintf("connection failed: %v", err))
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		msg := fmt.Sprintf("authentication rejected by CrowdSec LAPI (HTTP %d)", resp.StatusCode)
		b.recordError(msg)
		return errors.New(msg)
	}
	if resp.StatusCode != http.StatusOK {
		msg := fmt.Sprintf("CrowdSec LAPI returned HTTP %d", resp.StatusCode)
		b.recordError(msg)
		return errors.New(msg)
	}

	var stream crowdsecStreamResponse
	dec := json.NewDecoder(io.LimitReader(resp.Body, crowdSecMaxResponseBytes))
	if err := dec.Decode(&stream); err != nil && !errors.Is(err, io.EOF) {
		msg := fmt.Sprintf("invalid CrowdSec LAPI response: %v", err)
		b.recordError(msg)
		return errors.New(msg)
	}

	b.applyStream(stream, startup)
	return nil
}

func (b *CrowdSecBouncer) recordError(msg string) {
	b.dataMu.Lock()
	b.connected = false
	b.lastError = urlredact.Address(msg)
	b.dataMu.Unlock()
}

func (b *CrowdSecBouncer) applyStream(stream crowdsecStreamResponse, startup bool) {
	now := b.now()

	b.dataMu.Lock()
	defer b.dataMu.Unlock()

	if startup || b.ips == nil {
		b.ips = make(map[netip.Addr]time.Time)
		b.ranges = make(map[netip.Prefix]time.Time)
	} else {
		// Remove deleted decisions first.
		for _, d := range stream.Deleted {
			if !isEnforceableDecision(d) {
				continue
			}
			if addr, pfx, isRange, ok := parseDecisionTarget(d.Value); ok {
				if isRange {
					delete(b.ranges, pfx)
				} else {
					delete(b.ips, addr)
				}
			}
		}
		// Prune already-expired entries so maps don't drift between delta polls.
		for k, exp := range b.ips {
			if !now.Before(exp) {
				delete(b.ips, k)
			}
		}
		for k, exp := range b.ranges {
			if !now.Before(exp) {
				delete(b.ranges, k)
			}
		}
	}

	for _, d := range stream.New {
		if !isEnforceableDecision(d) {
			continue
		}
		exp, ok := parseDecisionExpiry(d, now)
		if !ok || !now.Before(exp) {
			continue
		}
		addr, pfx, isRange, ok := parseDecisionTarget(d.Value)
		if !ok {
			continue
		}
		if isRange {
			if prev, exists := b.ranges[pfx]; exists {
				if exp.After(prev) {
					b.ranges[pfx] = exp
				}
			} else if len(b.ranges) < maxCrowdSecRanges {
				b.ranges[pfx] = exp
			}
		} else {
			if prev, exists := b.ips[addr]; exists {
				if exp.After(prev) {
					b.ips[addr] = exp
				}
			} else if len(b.ips) < maxCrowdSecIPs {
				b.ips[addr] = exp
			}
		}
	}

	if len(b.ranges) == 0 {
		b.rangeSlice = nil
	} else {
		flat := make([]crowdsecRange, 0, len(b.ranges))
		for pfx, exp := range b.ranges {
			flat = append(flat, crowdsecRange{prefix: pfx, expiresAt: exp})
		}
		b.rangeSlice = flat
	}

	syncTime := now.UTC()
	b.connected = true
	b.lastSyncAt = &syncTime
	b.lastError = ""
}

// ValidateCrowdSecURL validates that rawURL is an http:// or https:// base URL with a host.
func ValidateCrowdSecURL(rawURL string) (string, error) {
	cleaned := strings.TrimRight(strings.TrimSpace(rawURL), "/")
	if cleaned == "" {
		return "", errors.New("crowdsec_url is required")
	}
	u, err := url.Parse(cleaned)
	if err != nil {
		return "", fmt.Errorf("invalid crowdsec_url: %w", urlredact.Query(err))
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("crowdsec_url must start with http:// or https://")
	}
	if strings.TrimSpace(u.Host) == "" {
		return "", errors.New("crowdsec_url must include a host")
	}
	return cleaned, nil
}

// TestCrowdSecConnection verifies reachability and bouncer API key authentication
// against a CrowdSec LAPI instance without mutating active bouncer state.
func TestCrowdSecConnection(ctx context.Context, rawURL, apiKey, version string) (bool, string) {
	baseURL, err := ValidateCrowdSecURL(rawURL)
	if err != nil {
		return false, err.Error()
	}
	apiKey = strings.TrimSpace(apiKey)
	if apiKey == "" {
		return false, "CrowdSec bouncer API key is required"
	}

	ua := "lune-crowdsec-bouncer"
	if v := strings.TrimSpace(version); v != "" {
		ua += "/" + v
	}
	client := newCrowdSecHTTPClient(10 * time.Second)

	tryReq := func(method, target string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, method, target, nil)
		if err != nil {
			return nil, urlredact.Query(err)
		}
		req.Header.Set("X-Api-Key", apiKey)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", ua)
		resp, err := client.Do(req)
		return resp, urlredact.Query(err)
	}

	resp, err := tryReq(http.MethodHead, baseURL+"/v1/decisions/stream")
	if err != nil {
		return false, urlredact.Address(fmt.Sprintf("could not reach CrowdSec LAPI: %v", err))
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()

	// Some proxies or minimal mocks disallow HEAD; fall back to a single-IP decision query.
	if resp.StatusCode == http.StatusMethodNotAllowed {
		resp, err = tryReq(http.MethodGet, baseURL+"/v1/decisions?ip=127.0.0.1")
		if err != nil {
			return false, urlredact.Address(fmt.Sprintf("could not reach CrowdSec LAPI: %v", err))
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}

	switch resp.StatusCode {
	case http.StatusOK:
		return true, "Connected to CrowdSec LAPI"
	case http.StatusUnauthorized, http.StatusForbidden:
		return false, fmt.Sprintf("authentication failed: invalid CrowdSec bouncer API key (HTTP %d)", resp.StatusCode)
	default:
		return false, fmt.Sprintf("CrowdSec LAPI returned unexpected HTTP %d", resp.StatusCode)
	}
}

func isEnforceableDecision(d crowdsecDecision) bool {
	if d.Simulated {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(d.Type), "ban") {
		return false
	}
	scope := strings.ToLower(strings.TrimSpace(d.Scope))
	return scope == "ip" || scope == "range"
}

func parseDecisionExpiry(d crowdsecDecision, now time.Time) (time.Time, bool) {
	if raw := strings.TrimSpace(d.Duration); raw != "" {
		if dur, err := time.ParseDuration(raw); err == nil {
			if dur <= 0 {
				return time.Time{}, false
			}
			return now.Add(dur), true
		}
	}
	if raw := strings.TrimSpace(d.Until); raw != "" {
		if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			return t, true
		}
		if t, err := time.Parse(time.RFC3339, raw); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func parseDecisionTarget(raw string) (netip.Addr, netip.Prefix, bool, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return netip.Addr{}, netip.Prefix{}, false, false
	}
	if strings.Contains(raw, "/") {
		pfx, err := netip.ParsePrefix(raw)
		if err != nil {
			return netip.Addr{}, netip.Prefix{}, false, false
		}
		addr := pfx.Addr()
		bits := pfx.Bits()
		if addr.Is4In6() {
			addr = addr.Unmap()
			bits -= 96
			if bits < 0 {
				return netip.Addr{}, netip.Prefix{}, false, false
			}
			pfx = netip.PrefixFrom(addr, bits)
		}
		pfx = pfx.Masked()
		if pfx.IsSingleIP() {
			a := pfx.Addr().Unmap()
			if !isSafeBlockAddr(a) {
				return netip.Addr{}, netip.Prefix{}, false, false
			}
			return a, netip.Prefix{}, false, true
		}
		if !isSafeBlockPrefix(pfx) {
			return netip.Addr{}, netip.Prefix{}, false, false
		}
		return netip.Addr{}, pfx, true, true
	}

	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return netip.Addr{}, netip.Prefix{}, false, false
	}
	addr = addr.Unmap()
	if !isSafeBlockAddr(addr) {
		return netip.Addr{}, netip.Prefix{}, false, false
	}
	return addr, netip.Prefix{}, false, true
}

func isSafeBlockAddr(addr netip.Addr) bool {
	return addr.IsValid() && !addr.IsLoopback() && !addr.IsUnspecified()
}

// isSafeBlockPrefix guards against malformed or overly broad prefixes (e.g. /0 or loopback ranges)
// that could accidentally lock out all traffic.
func isSafeBlockPrefix(pfx netip.Prefix) bool {
	if !pfx.IsValid() {
		return false
	}
	addr := pfx.Addr()
	if addr.Is4() {
		if pfx.Bits() < 8 {
			return false
		}
		if pfx.Contains(netip.MustParseAddr("127.0.0.1")) {
			return false
		}
		return true
	}
	if pfx.Bits() < 16 {
		return false
	}
	if pfx.Contains(netip.MustParseAddr("::1")) {
		return false
	}
	return true
}
