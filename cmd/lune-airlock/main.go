// Command lune-airlock is the minimal, zero-dependency Go stdlib Airlock front
// door for Lune Server. It owns all router-forwarded ports (:443 and :80 in ACME
// mode, or :5865 in proxy mode) under an unprivileged UID with zero access to
// Lune's database or media files.
package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
)

var acmeTokenPath = regexp.MustCompile(`^/\.well-known/acme-challenge/[A-Za-z0-9_-]{1,128}$`)

func main() {
	listenAddr := flag.String("listen", envOr("LUNE_AIRLOCK_LISTEN_ADDR", ":5865"), "Public listen address")
	httpAddr := flag.String("http-listen", strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_HTTP_ADDR")), "Optional :80 ACME/redirect listener")
	upstreamSock := flag.String("upstream-sock", envOr("LUNE_AIRLOCK_UPSTREAM_SOCK", "/run/lune/app.sock"), "Upstream Lune Unix socket")
	ctrlSock := flag.String("control-sock", envOr("LUNE_AIRLOCK_CONTROL_SOCK", "/run/lune/airlock-ctrl.sock"), "Control API Unix socket")
	statePath := flag.String("state", envOr("LUNE_AIRLOCK_STATE_FILE", "/data/airlock/state.json"), "Persistent JSON state path")
	secretFile := flag.String("secret-file", envOr("LUNE_AIRLOCK_SECRET_FILE", "/data/airlock/secret"), "Shared 32-byte secret file")
	tlsCert := flag.String("tls-cert", strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_TLS_CERT")), "TLS cert PEM (ACME mode)")
	tlsKey := flag.String("tls-key", strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_TLS_KEY")), "TLS key PEM (ACME mode)")
	domain := flag.String("domain", strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_DOMAIN")), "Public hostname (SNI + Host guard)")
	proxyIP := flag.String("proxy-ip", strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_PROXY_IP")), "Single trusted proxy IP/CIDR")
	blockAdmin := flag.Bool("block-admin", envBool("LUNE_AIRLOCK_BLOCK_ADMIN", true), "Block admin routes on public Airlock")
	requireAppr := flag.Bool("require-approval", envBool("LUNE_AIRLOCK_REQUIRE_APPROVAL", false), "Require admin approval for new devices")
	maxDevices := flag.Int("max-devices", envInt("LUNE_AIRLOCK_MAX_DEVICES_PER_USER", airlock.DefaultMaxDevicesPerUser), "Max devices per user")
	flag.Parse()

	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	secret, err := airlock.LoadOrGenerateSecret(*secretFile)
	if err != nil {
		log.Error("secret load failed", "error", err)
		os.Exit(1)
	}
	var proxyPrefix *netip.Prefix
	if *proxyIP != "" {
		p, err := parsePrefix(*proxyIP)
		if err != nil {
			log.Error("invalid proxy-ip", "error", err)
			os.Exit(1)
		}
		proxyPrefix = &p
	}

	tr := &http.Transport{
		MaxIdleConns: 128, IdleConnTimeout: 90 * time.Second, ResponseHeaderTimeout: 30 * time.Second,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", *upstreamSock)
		},
	}
	evCli := &http.Client{Transport: tr, Timeout: 3 * time.Second}
	engine, err := airlock.NewEngine(airlock.Options{
		StatePath: *statePath, Secret: secret, ProxyPrefix: proxyPrefix,
		BlockAdminRoutes: *blockAdmin, RequireAdminApproval: *requireAppr, MaxDevicesPerUser: *maxDevices,
		OnEvent: func(ev airlock.Event) {
			log.Info("airlock.event", "kind", ev.Kind, "device_id", ev.DeviceID, "user_id", ev.UserID, "ip", ev.ClientIP)
			postAirlockEvent(evCli, secret, ev)
		},
		OnPersistError: func(err error) {
			log.Error("failed to persist Airlock state", "error", err)
		},
	})
	if err != nil {
		log.Error("engine init failed", "error", err)
		os.Exit(1)
	}

	target, _ := url.Parse("http://lune.internal")
	proxy := &httputil.ReverseProxy{
		Transport: tr, FlushInterval: -1,
		Rewrite:      func(pr *httputil.ProxyRequest) { pr.SetURL(target); pr.Out.Host = pr.In.Host },
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) { w.WriteHeader(http.StatusBadGateway) },
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errCh := make(chan error, 3)

	ctrlLn, cleanupCtrl, err := listenUnix(*ctrlSock, 0o660)
	if err != nil {
		log.Error("control socket failed", "path", *ctrlSock, "error", err)
		os.Exit(1)
	}
	defer cleanupCtrl()
	ctrlSrv := &http.Server{Handler: engine.ControlHandler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, MaxHeaderBytes: 16 << 10}
	go serve(ctrlSrv, ctrlLn, errCh)

	var httpSrv *http.Server
	if *httpAddr != "" && *domain != "" {
		raw80, err := net.Listen("tcp", *httpAddr)
		if err != nil {
			log.Error(":80 listen failed", "addr", *httpAddr, "error", err)
			os.Exit(1)
		}
		httpSrv = &http.Server{Handler: acmePort80Handler(*domain, proxy), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second, MaxHeaderBytes: 16 << 10}
		log.Info("lune-airlock listening (HTTP :80 ACME/redirect)", "addr", *httpAddr, "domain", *domain)
		go serve(httpSrv, newConnLimit(raw80, 256, 32, nil), errCh)
	}

	pubHandler := engine.Handler(proxy)
	if *domain != "" {
		pubHandler = hostGuard(*domain, pubHandler)
	}
	rawPub, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		log.Error("public listen failed", "addr", *listenAddr, "error", err)
		os.Exit(1)
	}
	var pubLn net.Listener = newConnLimit(rawPub, 512, 64, proxyPrefix)
	pubSrv := &http.Server{Handler: pubHandler, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 120 * time.Second, MaxHeaderBytes: 64 << 10}
	if *tlsCert != "" && *tlsKey != "" {
		reloader := newSNICertReloader(*tlsCert, *tlsKey, *domain, log)
		tlsCfg := &tls.Config{
			MinVersion: tls.VersionTLS12, GetCertificate: reloader.GetCertificate, NextProtos: []string{"h2", "http/1.1"},
			CipherSuites: []uint16{
				tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
				tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
				tls.TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256, tls.TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
			},
		}
		pubSrv.TLSConfig = tlsCfg
		pubLn = tls.NewListener(pubLn, tlsCfg)
	} else if proxyPrefix == nil {
		log.Warn("lune-airlock running in proxy mode without LUNE_AIRLOCK_PROXY_IP; all clients share one IP for rate limits, 64-conn cap, and device alerts — set Trusted Proxies to your reverse proxy's single IP/CIDR")
	}
	log.Info("lune-airlock listening", "addr", *listenAddr, "tls", *tlsCert != "", "domain", *domain)
	go serve(pubSrv, pubLn, errCh)

	select {
	case err := <-errCh:
		log.Error("lune-airlock exited", "error", err)
		os.Exit(1)
	case <-ctx.Done():
		shCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = ctrlSrv.Shutdown(shCtx)
		if httpSrv != nil {
			_ = httpSrv.Shutdown(shCtx)
		}
		_ = pubSrv.Shutdown(shCtx)
	}
}

func serve(srv *http.Server, ln net.Listener, errCh chan<- error) {
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		errCh <- err
	}
}

func acmePort80Handler(domain string, upstream http.Handler) http.Handler {
	return hostGuard(domain, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		airlock.StripAirlockHeaders(r.Header)
		if r.Method == http.MethodGet && acmeTokenPath.MatchString(r.URL.Path) {
			upstream.ServeHTTP(w, r)
			return
		}
		http.Redirect(w, r, "https://"+domain+airlock.SafeRedirectPath(r.URL.RequestURI()), http.StatusPermanentRedirect)
	}))
}

func hostGuard(domain string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := r.Host
		if host, _, err := net.SplitHostPort(h); err == nil {
			h = host
		}
		if !strings.EqualFold(strings.TrimSpace(h), domain) {
			http.NotFound(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type sniCertReloader struct {
	certPath, keyPath, domain string
	log                       *slog.Logger
	mu                        sync.RWMutex
	cert                      *tls.Certificate
	ct, kt                    time.Time
}

func newSNICertReloader(certPath, keyPath, domain string, log *slog.Logger) *sniCertReloader {
	return &sniCertReloader{certPath: certPath, keyPath: keyPath, domain: strings.ToLower(strings.TrimSpace(domain)), log: log}
}

func (r *sniCertReloader) GetCertificate(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
	if r.domain != "" && !strings.EqualFold(strings.TrimSpace(hello.ServerName), r.domain) {
		return nil, errors.New("unrecognized server name")
	}
	ci, err := os.Stat(r.certPath)
	if err != nil {
		return nil, err
	}
	ki, err := os.Stat(r.keyPath)
	if err != nil {
		return nil, err
	}
	r.mu.RLock()
	if r.cert != nil && ci.ModTime().Equal(r.ct) && ki.ModTime().Equal(r.kt) {
		c := r.cert
		r.mu.RUnlock()
		return c, nil
	}
	r.mu.RUnlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	loaded, err := tls.LoadX509KeyPair(r.certPath, r.keyPath)
	if err != nil {
		return nil, err
	}
	r.cert, r.ct, r.kt = &loaded, ci.ModTime(), ki.ModTime()
	if r.log != nil {
		r.log.Info("loaded TLS cert", "domain", r.domain)
	}
	return r.cert, nil
}

func postAirlockEvent(cli *http.Client, secret []byte, ev airlock.Event) {
	body, err := json.Marshal(ev)
	if err != nil {
		return
	}
	const p = "/_internal/airlock-event"
	req, err := http.NewRequest(http.MethodPost, "http://lune.internal"+p, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(airlock.HeaderAirlockCtrl, airlock.SignControl(secret, http.MethodPost, p, time.Now().UTC().Unix(), body))
	if resp, err := cli.Do(req); err == nil {
		_ = resp.Body.Close()
	}
}

type connLimit struct {
	net.Listener
	maxGlobal, maxPerIP int
	exempt              *netip.Prefix
	mu                  sync.Mutex
	global              int
	perIP               map[string]int
}

func newConnLimit(ln net.Listener, maxGlobal, maxPerIP int, exempt *netip.Prefix) net.Listener {
	return &connLimit{Listener: ln, maxGlobal: maxGlobal, maxPerIP: maxPerIP, exempt: exempt, perIP: map[string]int{}}
}

func (l *connLimit) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		ip, skip := l.peer(c.RemoteAddr())
		l.mu.Lock()
		if l.global >= l.maxGlobal || (!skip && ip != "" && l.perIP[ip] >= l.maxPerIP) {
			l.mu.Unlock()
			_ = c.Close()
			continue
		}
		l.global++
		if !skip && ip != "" {
			l.perIP[ip]++
		}
		l.mu.Unlock()
		return &trackedConn{Conn: c, l: l, ip: ip, skip: skip}, nil
	}
}

func (l *connLimit) peer(a net.Addr) (string, bool) {
	h, _, err := net.SplitHostPort(a.String())
	if err != nil {
		h = a.String()
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(h))
	if err != nil {
		return "", false
	}
	addr = addr.Unmap()
	return addr.String(), l.exempt != nil && l.exempt.Contains(addr)
}

type trackedConn struct {
	net.Conn
	l    *connLimit
	ip   string
	skip bool
	once sync.Once
}

func (c *trackedConn) Close() error {
	c.once.Do(func() {
		c.l.mu.Lock()
		if c.l.global > 0 {
			c.l.global--
		}
		if !c.skip && c.ip != "" {
			if c.l.perIP[c.ip] <= 1 {
				delete(c.l.perIP, c.ip)
			} else {
				c.l.perIP[c.ip]--
			}
		}
		c.l.mu.Unlock()
	})
	return c.Conn.Close()
}

func listenUnix(p string, mode os.FileMode) (net.Listener, func(), error) {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return nil, nil, err
	}
	_ = os.Remove(p)
	ln, err := net.Listen("unix", p)
	if err != nil {
		return nil, nil, err
	}
	_ = os.Chmod(p, mode)
	return ln, func() { _ = ln.Close(); _ = os.Remove(p) }, nil
}

func parsePrefix(raw string) (netip.Prefix, error) {
	if strings.Contains(raw, "/") {
		return netip.ParsePrefix(raw)
	}
	a, err := netip.ParseAddr(raw)
	if err != nil {
		return netip.Prefix{}, err
	}
	return netip.PrefixFrom(a, a.BitLen()), nil
}

func envOr(k, fb string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return fb
}

func envBool(k string, fb bool) bool {
	if b, err := strconv.ParseBool(strings.TrimSpace(os.Getenv(k))); err == nil {
		return b
	}
	return fb
}

func envInt(k string, fb int) int {
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv(k))); err == nil {
		return n
	}
	return fb
}
