// Package tsnode manages an optional embedded Tailscale node (via tailscale.com/tsnet)
// inside Lune Server. It is strictly opt-in: when disabled, no Tailscale state,
// goroutines, or outbound connections are created, so external/Unraid Tailscale
// deployments continue working untouched.
package tsnode

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

const (
	DefaultHostname = "lune"
	StateStopped    = "Stopped"
	StateStarting   = "Starting"
	StateNeedsLogin = "NeedsLogin"
	StateRunning    = "Running"
	StateError      = "Error"
)

var hostnamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// Config controls the optional embedded tsnet node (private tailnet only — never public Funnel).
type Config struct {
	Enabled    bool   `json:"enabled"`
	Hostname   string `json:"hostname"`
	AuthKey    string `json:"auth_key,omitempty"`
	ControlURL string `json:"control_url,omitempty"`
}

// NodeStatus describes the live state of the embedded tsnet node.
type NodeStatus struct {
	Enabled          bool     `json:"enabled"`
	Running          bool     `json:"running"`
	BackendState     string   `json:"backend_state"`
	Hostname         string   `json:"hostname"`
	DNSName          string   `json:"dns_name,omitempty"`
	HTTPSURL         string   `json:"https_url,omitempty"`
	TailscaleIPs     []string `json:"tailscale_ips"`
	AuthURL          string   `json:"auth_url,omitempty"`
	ExternalDetected bool     `json:"external_detected"`
	LastError        string   `json:"last_error,omitempty"`
}

// NormalizeHostname trims, lowercases, and defaults empty values to "lune".
func NormalizeHostname(raw string) string {
	h := strings.ToLower(strings.TrimSpace(raw))
	if h == "" {
		return DefaultHostname
	}
	return h
}

// ValidateHostname checks that raw is a valid DNS label (1..63 lowercase alnum/hyphen).
func ValidateHostname(raw string) (string, error) {
	h := NormalizeHostname(raw)
	if !hostnamePattern.MatchString(h) {
		return "", fmt.Errorf("invalid Tailscale hostname %q: use 1-63 lowercase letters, digits, or hyphens", raw)
	}
	return h, nil
}

// ValidateControlURL checks an optional custom control server URL (e.g. Headscale).
func ValidateControlURL(raw string) (string, error) {
	u := strings.TrimRight(strings.TrimSpace(raw), "/")
	if u == "" {
		return "", nil
	}
	parsed, err := url.Parse(u)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" {
		return "", fmt.Errorf("invalid Tailscale control_url %q: must be an http:// or https:// URL", raw)
	}
	return u, nil
}

// DetectExternalTailscale reports whether an external Tailscale daemon (such as
// Unraid's built-in "Use Tailscale" container integration) appears to be present.
func DetectExternalTailscale() bool {
	if strings.TrimSpace(os.Getenv("TS_SERVE_CONFIG")) != "" || strings.TrimSpace(os.Getenv("TAILSCALE_STATE_DIR")) != "" {
		return true
	}
	for _, sock := range []string{"/var/run/tailscale/tailscaled.sock", "/tmp/tailscaled.sock"} {
		if _, err := os.Stat(sock); err == nil {
			return true
		}
	}
	return false
}

// Service manages the lifecycle of Lune's optional embedded Tailscale node.
type Service struct {
	parentCtx context.Context
	stateDir  string
	handler   http.Handler
	logger    *slog.Logger

	mu      sync.Mutex
	cfg     Config
	status  NodeStatus
	cancel  context.CancelFunc
	tsSrv   *tsnet.Server
	servers []*http.Server
	doneCh  chan struct{}
}

// NewService constructs a stopped tsnode Service. Call Configure() to start it if enabled.
func NewService(ctx context.Context, stateDir string, handler http.Handler, logger *slog.Logger) *Service {
	if ctx == nil {
		ctx = context.Background()
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		parentCtx: ctx,
		stateDir:  stateDir,
		handler:   handler,
		logger:    logger,
		status: NodeStatus{
			BackendState:     StateStopped,
			Hostname:         DefaultHostname,
			TailscaleIPs:     []string{},
			ExternalDetected: DetectExternalTailscale(),
		},
	}
}

// SetHandler updates the HTTP handler served over Tailscale (used when wiring after NewHandler).
func (s *Service) SetHandler(h http.Handler) {
	s.mu.Lock()
	s.handler = h
	s.mu.Unlock()
}

// Status returns a snapshot of the embedded Tailscale node's state.
func (s *Service) Status() NodeStatus {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.status
	out.ExternalDetected = DetectExternalTailscale()
	if out.TailscaleIPs == nil {
		out.TailscaleIPs = []string{}
	} else {
		cp := make([]string, len(out.TailscaleIPs))
		copy(cp, out.TailscaleIPs)
		out.TailscaleIPs = cp
	}
	return out
}

// Configure starts, stops, or restarts the embedded Tailscale node to match cfg.
func (s *Service) Configure(cfg Config) error {
	hostname, err := ValidateHostname(cfg.Hostname)
	if err != nil {
		return err
	}
	controlURL, err := ValidateControlURL(cfg.ControlURL)
	if err != nil {
		return err
	}
	cfg.Hostname = hostname
	cfg.ControlURL = controlURL
	cfg.AuthKey = strings.TrimSpace(cfg.AuthKey)

	s.mu.Lock()
	same := s.cfg.Enabled == cfg.Enabled &&
		s.cfg.Hostname == cfg.Hostname &&
		s.cfg.AuthKey == cfg.AuthKey &&
		s.cfg.ControlURL == cfg.ControlURL
	if same && (cfg.Enabled == (s.tsSrv != nil)) {
		s.mu.Unlock()
		return nil
	}
	s.mu.Unlock()

	s.stopLockedOutside()

	if !cfg.Enabled {
		s.mu.Lock()
		s.cfg = cfg
		s.status = NodeStatus{
			Enabled:          false,
			Running:          false,
			BackendState:     StateStopped,
			Hostname:         cfg.Hostname,
			TailscaleIPs:     []string{},
			ExternalDetected: DetectExternalTailscale(),
		}
		s.mu.Unlock()
		return nil
	}

	if s.stateDir == "" {
		return errors.New("tailscale state directory is not configured")
	}
	if err := os.MkdirAll(s.stateDir, 0o700); err != nil {
		return fmt.Errorf("create tailscale state directory: %w", err)
	}

	runCtx, cancel := context.WithCancel(s.parentCtx)
	doneCh := make(chan struct{})

	tsSrv := &tsnet.Server{
		Dir:        s.stateDir,
		Hostname:   cfg.Hostname,
		AuthKey:    cfg.AuthKey,
		ControlURL: cfg.ControlURL,
		UserLogf: func(format string, args ...any) {
			msg := strings.TrimSpace(fmt.Sprintf(format, args...))
			if msg == "" {
				return
			}
			s.logger.Info("tailscale node", "message", msg)
			if authURL := extractAuthURL(msg); authURL != "" {
				s.mu.Lock()
				if s.status.AuthURL != authURL {
					s.status.AuthURL = authURL
					s.status.BackendState = StateNeedsLogin
				}
				s.mu.Unlock()
			}
		},
		Logf: func(string, ...any) {}, // Keep verbose wireguard/netstack debug logs quiet.
	}

	s.mu.Lock()
	s.cfg = cfg
	s.cancel = cancel
	s.tsSrv = tsSrv
	s.doneCh = doneCh
	s.status = NodeStatus{
		Enabled:          true,
		Running:          false,
		BackendState:     StateStarting,
		Hostname:         cfg.Hostname,
		TailscaleIPs:     []string{},
		ExternalDetected: DetectExternalTailscale(),
	}
	handler := s.handler
	s.mu.Unlock()

	s.logger.Info("starting embedded Tailscale node", "hostname", cfg.Hostname, "dir", s.stateDir)
	go s.runNode(runCtx, tsSrv, cfg, handler, doneCh)
	return nil
}

// Logout signs the embedded Tailscale node out and removes its persisted state so it can be re-enrolled.
func (s *Service) Logout(ctx context.Context) error {
	s.mu.Lock()
	tsSrv := s.tsSrv
	wasEnabled := s.cfg.Enabled
	prevCfg := s.cfg
	s.mu.Unlock()

	if tsSrv != nil {
		if lc, err := tsSrv.LocalClient(); err == nil {
			logoutCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			_ = lc.Logout(logoutCtx)
			cancel()
		}
	}
	s.stopLockedOutside()

	if s.stateDir != "" {
		_ = os.RemoveAll(s.stateDir)
	}

	s.mu.Lock()
	s.status = NodeStatus{
		Enabled:          wasEnabled,
		Running:          false,
		BackendState:     StateStopped,
		Hostname:         prevCfg.Hostname,
		TailscaleIPs:     []string{},
		ExternalDetected: DetectExternalTailscale(),
	}
	s.mu.Unlock()

	if wasEnabled {
		prevCfg.AuthKey = ""
		return s.Configure(prevCfg)
	}
	return nil
}

// Close shuts down the embedded Tailscale node cleanly.
func (s *Service) Close() {
	s.stopLockedOutside()
}

func (s *Service) stopLockedOutside() {
	s.mu.Lock()
	cancel := s.cancel
	tsSrv := s.tsSrv
	servers := s.servers
	doneCh := s.doneCh
	s.cancel = nil
	s.tsSrv = nil
	s.servers = nil
	s.doneCh = nil
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	for _, srv := range servers {
		if srv != nil {
			_ = srv.Shutdown(shutdownCtx)
		}
	}
	if tsSrv != nil {
		_ = tsSrv.Close()
	}
	if doneCh != nil {
		select {
		case <-doneCh:
		case <-time.After(5 * time.Second):
		}
	}
}

func (s *Service) runNode(ctx context.Context, tsSrv *tsnet.Server, cfg Config, handler http.Handler, doneCh chan struct{}) {
	defer close(doneCh)

	if err := tsSrv.Start(); err != nil {
		s.setError(fmt.Errorf("start tsnet server: %w", err))
		return
	}

	// Poll LocalClient status in background so NeedsLogin AuthURL and Running DNSName update immediately.
	go s.watchStatus(ctx, tsSrv)

	if _, err := tsSrv.Up(ctx); err != nil {
		if ctx.Err() == nil {
			s.setError(fmt.Errorf("bring up tailscale node: %w", err))
		}
		return
	}
	s.refreshStatusOnce(ctx, tsSrv)

	if handler == nil {
		handler = http.NotFoundHandler()
	}

	var started []*http.Server

	// 1. Always serve private tailnet HTTP on :5863 (works even without MagicDNS HTTPS
	//    enabled and acts as a clean private origin for a remote lune-airlock ACL).
	if lnHTTP, err := tsSrv.Listen("tcp", ":5863"); err != nil {
		s.logger.Warn("tailscale :5863 listener failed", "error", err)
	} else {
		srv := newStreamSafeServer(handler)
		started = append(started, srv)
		go func() {
			s.logger.Info("embedded Tailscale listening (HTTP)", "addr", ":5863", "hostname", cfg.Hostname)
			if err := srv.Serve(lnHTTP); err != nil && !errors.Is(err, http.ErrServerClosed) && ctx.Err() == nil {
				s.logger.Warn("tailscale :5863 server stopped", "error", err)
			}
		}()
	}

	// 2. Serve automatic private tailnet HTTPS on :443 (never public Funnel — public access uses Airlock).
	lnTLS, tlsErr := tsSrv.ListenTLS("tcp", ":443")
	if tlsErr != nil {
		s.logger.Warn("tailscale HTTPS :443 listener unavailable (enable HTTPS Certificates in Tailscale Admin to use https://<node>.ts.net)", "error", tlsErr)
	} else {
		srvTLS := newStreamSafeServer(handler)
		started = append(started, srvTLS)
		go func() {
			s.logger.Info("embedded Tailscale listening (HTTPS)", "addr", ":443", "hostname", cfg.Hostname)
			if err := srvTLS.Serve(lnTLS); err != nil && !errors.Is(err, http.ErrServerClosed) && ctx.Err() == nil {
				s.logger.Warn("tailscale :443 server stopped", "error", err)
			}
		}()

		// Redirect tailnet HTTP :80 -> HTTPS when :443 is up.
		if ln80, err := tsSrv.Listen("tcp", ":80"); err == nil {
			redirSrv := &http.Server{
				Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					host := strings.TrimSuffix(s.Status().DNSName, ".")
					if host == "" {
						host = r.Host
					}
					http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusPermanentRedirect)
				}),
				ReadHeaderTimeout: 10 * time.Second,
				ReadTimeout:       15 * time.Second,
				WriteTimeout:      15 * time.Second,
			}
			started = append(started, redirSrv)
			go func() {
				_ = redirSrv.Serve(ln80)
			}()
		}
	}

	s.mu.Lock()
	if s.tsSrv == tsSrv {
		s.servers = started
		s.status.Running = true
		s.status.BackendState = StateRunning
		s.status.AuthURL = ""
		s.status.LastError = ""
	}
	s.mu.Unlock()

	<-ctx.Done()
}

func (s *Service) watchStatus(ctx context.Context, tsSrv *tsnet.Server) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		s.refreshStatusOnce(ctx, tsSrv)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) refreshStatusOnce(ctx context.Context, tsSrv *tsnet.Server) {
	lc, err := tsSrv.LocalClient()
	if err != nil {
		return
	}
	stCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	st, err := lc.StatusWithoutPeers(stCtx)
	if err != nil || st == nil {
		return
	}

	ips := make([]string, 0, len(st.TailscaleIPs))
	for _, ip := range st.TailscaleIPs {
		ips = append(ips, ip.String())
	}
	var dnsName string
	if st.Self != nil {
		dnsName = strings.TrimSuffix(strings.TrimSpace(st.Self.DNSName), ".")
	}
	httpsURL := ""
	if dnsName != "" {
		httpsURL = "https://" + dnsName
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.tsSrv != tsSrv {
		return
	}
	if st.BackendState != "" {
		s.status.BackendState = st.BackendState
	}
	s.status.TailscaleIPs = ips
	s.status.DNSName = dnsName
	s.status.HTTPSURL = httpsURL
	if st.AuthURL != "" {
		if s.status.AuthURL != st.AuthURL {
			s.logger.Warn("embedded Tailscale node requires sign-in", "auth_url", st.AuthURL)
		}
		s.status.AuthURL = st.AuthURL
	}
	if st.BackendState == StateRunning {
		s.status.Running = true
		s.status.AuthURL = ""
		s.status.LastError = ""
	}
}

func (s *Service) setError(err error) {
	s.logger.Error("embedded Tailscale error", "error", err)
	s.mu.Lock()
	s.status.Running = false
	s.status.BackendState = StateError
	s.status.LastError = err.Error()
	s.mu.Unlock()
}

func newStreamSafeServer(handler http.Handler) *http.Server {
	return &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		// WriteTimeout is intentionally 0 so long-lived media streams and SSE are never terminated.
	}
}

func extractAuthURL(msg string) string {
	for _, tok := range strings.Fields(msg) {
		if strings.HasPrefix(tok, "https://login.tailscale.com/") || strings.HasPrefix(tok, "https://") && strings.Contains(tok, "/a/") {
			return strings.TrimRight(tok, ".,);")
		}
	}
	return ""
}
