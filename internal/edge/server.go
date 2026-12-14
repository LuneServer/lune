package edge

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/caddyserver/certmagic"
	"github.com/libdns/cloudflare"

	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
)

// PeerHooks supplies optional live peer checks for the edge listener.
type PeerHooks struct {
	// IsTrustedPeer exempts configured reverse-proxy peers from the per-IP TCP connection cap.
	IsTrustedPeer func(netip.Addr) bool
	// IsPreTLSBlocked drops connections from blocklisted / CrowdSec-banned IPs before TLS handshake in ACME mode.
	IsPreTLSBlocked func(netip.Addr) bool
}

// Server manages Lune's embedded HTTP/HTTPS edge listener.
type Server struct {
	cfg     config.Config
	handler http.Handler
	logger  *slog.Logger
	peers   PeerHooks
}

// New creates a new embedded edge server.
func New(cfg config.Config, handler http.Handler, logger *slog.Logger) *Server {
	return NewWithPeers(cfg, handler, logger, PeerHooks{})
}

// NewWithPeers creates an embedded edge server with live peer-trust and pre-TLS block hooks.
func NewWithPeers(cfg config.Config, handler http.Handler, logger *slog.Logger, peers PeerHooks) *Server {
	return &Server{
		cfg:     cfg,
		handler: handler,
		logger:  logger,
		peers:   peers,
	}
}

// Run starts the edge server and shuts it down gracefully when ctx is canceled.
func (s *Server) Run(ctx context.Context) error {
	if strings.TrimSpace(s.cfg.UnixListenPath) != "" {
		return s.runAirlockUpstream(ctx)
	}
	switch s.cfg.EdgeMode {
	case config.EdgeModeLocal, config.EdgeModeDev, config.EdgeModeProxy, config.EdgeModeTailscale:
		return s.runHTTP(ctx)
	case config.EdgeModeACME:
		return s.runACME(ctx)
	default:
		return fmt.Errorf("unsupported edge mode: %s", s.cfg.EdgeMode)
	}
}

// runAirlockUpstream runs Lune behind the separate-process lune-airlock binary:
//   - Unix domain socket for Airlock-forwarded traffic (and ACME HTTP-01 challenges when exporting certs),
//   - optional LAN-only TCP listener (never trusting X-Forwarded-For),
//   - optional CertMagic PEM exporter so lune-airlock terminates TLS on :443 and owns :80.
func (s *Server) runAirlockUpstream(ctx context.Context) error {
	sockPath := strings.TrimSpace(s.cfg.UnixListenPath)
	if err := os.MkdirAll(filepath.Dir(sockPath), 0o755); err != nil {
		return fmt.Errorf("create unix socket dir: %w", err)
	}
	_ = os.Remove(sockPath)
	unixLn, err := net.Listen("unix", sockPath)
	if err != nil {
		return fmt.Errorf("listen unix %s: %w", sockPath, err)
	}
	_ = os.Chmod(sockPath, 0o660)
	defer func() {
		_ = unixLn.Close()
		_ = os.Remove(sockPath)
	}()

	unixHandler := s.handler
	var magic *certmagic.Config
	var cache *certmagic.Cache
	if s.cfg.EdgeMode == config.EdgeModeACME && strings.TrimSpace(s.cfg.ACMECertExportDir) != "" && s.cfg.Domain != "" {
		if err := os.MkdirAll(s.cfg.CertDir(), 0o700); err != nil {
			return fmt.Errorf("create cert directory: %w", err)
		}
		var issuer *certmagic.ACMEIssuer
		magic, issuer, cache = newACMEConfig(s.cfg, s.logger)
		defer cache.Stop()
		if s.cfg.ACMEDNSProvider == "" && issuer != nil {
			// lune-airlock owns :80 and forwards ONLY GET /.well-known/acme-challenge/* here.
			unixHandler = issuer.HTTPChallengeHandler(unixHandler)
		}
	}

	unixSrv := &http.Server{
		Handler:           unixHandler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	var lanSrv *http.Server
	var lanLn net.Listener
	if addr := strings.TrimSpace(s.cfg.LANListenAddr); addr != "" {
		rawLAN, err := net.Listen("tcp", addr)
		if err != nil {
			return fmt.Errorf("listen LAN %s: %w", addr, err)
		}
		lanLn = newConnLimitListenerWithOptions(rawLAN, connLimitOptions{
			maxGlobal: defaultMaxConnsGlobal,
			maxPerIP:  defaultMaxConnsPerIP,
		})
		lanSrv = &http.Server{
			Addr:              addr,
			Handler:           lanOnlyMiddleware(s.handler, s.logger),
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       30 * time.Second,
			IdleTimeout:       120 * time.Second,
			MaxHeaderBytes:    64 << 10,
		}
	}

	errCh := make(chan error, 2)
	go func() {
		s.logger.Info("lune listening on Airlock Unix socket", "path", sockPath, "mode", s.cfg.EdgeMode)
		if err := unixSrv.Serve(unixLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()
	if lanSrv != nil && lanLn != nil {
		go func() {
			s.logger.Info("lune listening on LAN-only port", "addr", s.cfg.LANListenAddr)
			if err := lanSrv.Serve(lanLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- err
			}
		}()
	}

	if magic != nil {
		go s.runACMECertExporter(ctx, magic, s.cfg.Domain, s.cfg.ACMECertDomain(), strings.TrimSpace(s.cfg.ACMECertExportDir))
	}

	select {
	case err := <-errCh:
		shCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if lanSrv != nil {
			_ = lanSrv.Shutdown(shCtx)
		}
		_ = unixSrv.Shutdown(shCtx)
		return err
	case <-ctx.Done():
		shCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if lanSrv != nil {
			_ = lanSrv.Shutdown(shCtx)
		}
		return unixSrv.Shutdown(shCtx)
	}
}

func (s *Server) runACMECertExporter(ctx context.Context, magic *certmagic.Config, domain, certDomain, exportDir string) {
	if strings.TrimSpace(certDomain) == "" {
		certDomain = domain
	}
	syncOnce := func() bool {
		if err := magic.ManageSync(ctx, []string{certDomain}); err != nil {
			if ctx.Err() == nil {
				s.logger.Warn("ACME certificate sync failed; will retry", "domain", domain, "cert_domain", certDomain, "error", err)
			}
			return false
		}
		if err := exportCertMagicPEM(magic, domain, exportDir); err != nil {
			s.logger.Error("failed to export ACME cert for lune-airlock", "domain", domain, "cert_domain", certDomain, "error", err)
			return false
		}
		s.logger.Info("exported ACME certificate for lune-airlock", "domain", domain, "cert_domain", certDomain, "dir", exportDir)
		return true
	}

	// Retry quickly on initial boot until cert is obtained, then sync every 6h for renewals.
	if !syncOnce() {
		retry := time.NewTicker(15 * time.Second)
		for !syncOnce() {
			select {
			case <-ctx.Done():
				retry.Stop()
				return
			case <-retry.C:
			}
		}
		retry.Stop()
	}

	ticker := time.NewTicker(6 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := exportCertMagicPEM(magic, domain, exportDir); err != nil && ctx.Err() == nil {
				s.logger.Warn("periodic ACME cert export failed", "domain", domain, "cert_domain", certDomain, "error", err)
			}
		}
	}
}

func exportCertMagicPEM(magic *certmagic.Config, domain, exportDir string) error {
	tlsCert, err := magic.GetCertificate(&tls.ClientHelloInfo{ServerName: domain})
	if err != nil || tlsCert == nil || len(tlsCert.Certificate) == 0 || tlsCert.PrivateKey == nil {
		return fmt.Errorf("load managed cert: %w", err)
	}
	var certBuf bytes.Buffer
	for _, der := range tlsCert.Certificate {
		if err := pem.Encode(&certBuf, &pem.Block{Type: "CERTIFICATE", Bytes: der}); err != nil {
			return err
		}
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(tlsCert.PrivateKey)
	if err != nil {
		return fmt.Errorf("marshal private key: %w", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})

	if err := os.MkdirAll(exportDir, 0o750); err != nil {
		return err
	}
	if err := atomicWriteFile(filepath.Join(exportDir, "cert.pem"), certBuf.Bytes(), 0o640); err != nil {
		return err
	}
	return atomicWriteFile(filepath.Join(exportDir, "key.pem"), keyPEM, 0o640)
}

func atomicWriteFile(dst string, data []byte, mode os.FileMode) error {
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, data, mode); err != nil {
		return err
	}
	if err := os.Chmod(tmp, mode); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// lanOnlyMiddleware restricts the direct LAN listener to direct private/loopback/Tailscale peers
// based strictly on r.RemoteAddr AND rejects any request carrying reverse-proxy forwarding headers
// so a reverse proxy still pointing at :5863 cannot bypass lune-airlock (:5865).
func lanOnlyMiddleware(next http.Handler, logger *slog.Logger) http.Handler {
	var warnOnce sync.Once
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hasForwardingHeaders(r.Header) {
			warnOnce.Do(func() {
				if logger != nil {
					logger.Warn("direct LAN listener rejected proxied request; point your reverse proxy at :5865 (lune-airlock) instead of :5863",
						"remote_addr", r.RemoteAddr)
				}
			})
			http.NotFound(w, r)
			return
		}
		host := r.RemoteAddr
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		addr, err := netip.ParseAddr(strings.TrimSpace(host))
		if err != nil || !security.IsPrivateOrLocalIP(addr.Unmap()) {
			http.NotFound(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func hasForwardingHeaders(h http.Header) bool {
	for _, k := range []string{
		"X-Forwarded-For",
		"Forwarded",
		"X-Real-IP",
		"CF-Connecting-IP",
		"True-Client-IP",
		"Fly-Client-IP",
	} {
		if strings.TrimSpace(h.Get(k)) != "" {
			return true
		}
	}
	return false
}

func (s *Server) runHTTP(ctx context.Context) error {
	rawLn, err := net.Listen("tcp", s.cfg.ListenAddr)
	if err != nil {
		return err
	}
	ln := newConnLimitListenerWithOptions(rawLn, connLimitOptions{
		maxGlobal:     defaultMaxConnsGlobal,
		maxPerIP:      defaultMaxConnsPerIP,
		isTrustedPeer: s.peers.IsTrustedPeer,
	})

	srv := &http.Server{
		Addr:              s.cfg.ListenAddr,
		Handler:           s.handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		// WriteTimeout is intentionally 0 so long-lived media streams and SSE are not cut off.
	}

	errCh := make(chan error, 1)
	go func() {
		s.logger.Info("lune edge listening (HTTP)", "mode", s.cfg.EdgeMode, "addr", s.cfg.ListenAddr)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}

// hostEnforcementMiddleware rejects requests whose Host header does not match the
// configured ACME domain, defending against DNS rebinding and direct-IP probing.
func hostEnforcementMiddleware(domain string, next http.Handler) http.Handler {
	expected := strings.ToLower(strings.TrimSpace(domain))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if !strings.EqualFold(strings.TrimSpace(host), expected) {
			http.Error(w, "misdirected request", http.StatusMisdirectedRequest)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// newACMEConfig builds an isolated CertMagic configuration and bound ACMEIssuer so
// HTTP-01 challenge handling never relies on the unconfigured global certmagic.DefaultACME template.
func newACMEConfig(cfg config.Config, logger *slog.Logger) (*certmagic.Config, *certmagic.ACMEIssuer, *certmagic.Cache) {
	storage := &certmagic.FileStorage{Path: cfg.CertDir()}
	var magic *certmagic.Config
	cache := certmagic.NewCache(certmagic.CacheOptions{
		GetConfigForCert: func(certmagic.Certificate) (*certmagic.Config, error) {
			return magic, nil
		},
	})
	magic = certmagic.New(cache, certmagic.Config{
		Storage: storage,
	})

	acmeTemplate := certmagic.ACMEIssuer{
		CA:     certmagic.LetsEncryptProductionCA,
		Email:  cfg.ACMEEmail,
		Agreed: true,
	}
	if cfg.ACMEStaging {
		acmeTemplate.CA = certmagic.LetsEncryptStagingCA
	}
	if customCA := strings.TrimSpace(cfg.ACMECA); customCA != "" {
		acmeTemplate.CA = customCA
	}
	if caRootPath := strings.TrimSpace(cfg.ACMECARoot); caRootPath != "" {
		if pemBytes, err := os.ReadFile(caRootPath); err == nil {
			pool, _ := x509.SystemCertPool()
			if pool == nil {
				pool = x509.NewCertPool()
			}
			if pool.AppendCertsFromPEM(pemBytes) {
				acmeTemplate.TrustedRoots = pool
			} else if logger != nil {
				logger.Warn("failed to parse LUNE_ACME_CA_ROOT PEM", "path", caRootPath)
			}
		} else if logger != nil {
			logger.Warn("failed to read LUNE_ACME_CA_ROOT", "path", caRootPath, "error", err)
		}
	}
	if strings.TrimSpace(cfg.ACMECertExportDir) != "" {
		// In Airlock mode, lune-airlock owns public :80 and :443 and forwards /.well-known/acme-challenge/*
		// over the Unix socket to issuer.HTTPChallengeHandler. Keep CertMagic off public :80/:443.
		acmeTemplate.ListenHost = "127.0.0.1"
		acmeTemplate.AltHTTPPort = 5880
		acmeTemplate.DisableTLSALPNChallenge = true
	}
	if cfg.ACMEDNSProvider == "cloudflare" {
		acmeTemplate.DNS01Solver = &certmagic.DNS01Solver{
			DNSManager: certmagic.DNSManager{
				DNSProvider: &cloudflare.Provider{APIToken: cfg.CloudflareAPIToken},
			},
		}
		acmeTemplate.DisableHTTPChallenge = true
		acmeTemplate.DisableTLSALPNChallenge = true
		if logger != nil {
			logger.Info("configured ACME DNS-01 solver", "provider", "cloudflare")
		}
	}

	issuer := certmagic.NewACMEIssuer(magic, acmeTemplate)
	magic.Issuers = []certmagic.Issuer{issuer}
	return magic, issuer, cache
}

func (s *Server) newACMERedirectHandler(issuer *certmagic.ACMEIssuer) http.Handler {
	redirectHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		target := "https://" + s.cfg.Domain + r.URL.RequestURI()
		http.Redirect(w, r, target, http.StatusPermanentRedirect)
	})
	if s.cfg.ACMEDNSProvider == "" && issuer != nil {
		return issuer.HTTPChallengeHandler(redirectHandler)
	}
	return redirectHandler
}

// strictSNIGetCertificate refuses TLS handshakes for any SNI other than domain,
// ensuring bare-IP probes and sibling subdomains cannot retrieve a wildcard certificate.
func strictSNIGetCertificate(domain string, next func(*tls.ClientHelloInfo) (*tls.Certificate, error)) func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	expected := strings.ToLower(strings.TrimSpace(domain))
	return func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if expected != "" && !strings.EqualFold(strings.TrimSpace(hello.ServerName), expected) {
			return nil, errors.New("unrecognized server name")
		}
		return next(hello)
	}
}

func (s *Server) runACME(ctx context.Context) error {
	if err := os.MkdirAll(s.cfg.CertDir(), 0o700); err != nil {
		return fmt.Errorf("create cert directory: %w", err)
	}

	magic, issuer, cache := newACMEConfig(s.cfg, s.logger)
	defer cache.Stop()
	certDomain := s.cfg.ACMECertDomain()
	if err := magic.ManageSync(ctx, []string{certDomain}); err != nil {
		return fmt.Errorf("manage ACME certificate for %s: %w", certDomain, err)
	}

	tlsCfg := magic.TLSConfig()
	tlsCfg.GetCertificate = strictSNIGetCertificate(s.cfg.Domain, tlsCfg.GetCertificate)
	tlsCfg.MinVersion = tls.VersionTLS12
	// Pin AEAD-only cipher suites for TLS 1.2 (TLS 1.3 suites are always AEAD and managed by Go).
	tlsCfg.CipherSuites = []uint16{
		tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
		tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
		tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
		tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
		tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
		tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
	}
	for _, proto := range []string{"http/1.1", "h2"} {
		if !slices.Contains(tlsCfg.NextProtos, proto) {
			tlsCfg.NextProtos = append([]string{proto}, tlsCfg.NextProtos...)
		}
	}

	rawHTTPSLn, err := net.Listen("tcp", s.cfg.ListenAddr)
	if err != nil {
		return fmt.Errorf("listen HTTPS %s: %w", s.cfg.ListenAddr, err)
	}
	httpsConnLn := newConnLimitListenerWithOptions(rawHTTPSLn, connLimitOptions{
		maxGlobal:     defaultMaxConnsGlobal,
		maxPerIP:      defaultMaxConnsPerIP,
		isBlockedPeer: s.peers.IsPreTLSBlocked,
	})
	httpsLn := tls.NewListener(httpsConnLn, tlsCfg)

	httpsSrv := &http.Server{
		Addr:              s.cfg.ListenAddr,
		Handler:           hostEnforcementMiddleware(s.cfg.Domain, s.handler),
		TLSConfig:         tlsCfg,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	// HTTP-01 challenge + HTTPS redirect listener on :80.
	// When using DNS-01, port 80 is optional so users only need to expose :443.
	var httpSrv *http.Server
	var httpLn net.Listener
	if rawHTTPLn, err := net.Listen("tcp", s.cfg.HTTPAddr); err != nil {
		if s.cfg.ACMEDNSProvider == "" {
			_ = httpsLn.Close()
			return fmt.Errorf("listen HTTP %s: %w", s.cfg.HTTPAddr, err)
		}
		s.logger.Warn("HTTP redirect port unavailable under DNS-01; serving HTTPS only", "addr", s.cfg.HTTPAddr, "error", err)
	} else {
		httpLn = newConnLimitListenerWithOptions(rawHTTPLn, connLimitOptions{
			maxGlobal:     defaultMaxConnsGlobal,
			maxPerIP:      defaultMaxConnsPerIP,
			isBlockedPeer: s.peers.IsPreTLSBlocked,
		})
		httpSrv = &http.Server{
			Addr:              s.cfg.HTTPAddr,
			Handler:           s.newACMERedirectHandler(issuer),
			ReadHeaderTimeout: 10 * time.Second,
			ReadTimeout:       15 * time.Second,
			WriteTimeout:      15 * time.Second,
			IdleTimeout:       30 * time.Second,
			MaxHeaderBytes:    64 << 10,
		}
	}

	errCh := make(chan error, 2)
	if httpSrv != nil && httpLn != nil {
		go func() {
			s.logger.Info("lune edge listening (ACME redirect/HTTP-01)", "addr", s.cfg.HTTPAddr)
			if err := httpSrv.Serve(httpLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				errCh <- err
			}
		}()
	}
	go func() {
		s.logger.Info("lune edge listening (ACME HTTPS)", "addr", s.cfg.ListenAddr, "domain", s.cfg.Domain, "cert_domain", certDomain, "staging", s.cfg.ACMEStaging)
		if err := httpsSrv.Serve(httpsLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if httpSrv != nil {
			_ = httpSrv.Shutdown(shutdownCtx)
		}
		_ = httpsSrv.Shutdown(shutdownCtx)
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if httpSrv != nil {
			_ = httpSrv.Shutdown(shutdownCtx)
		}
		return httpsSrv.Shutdown(shutdownCtx)
	}
}
