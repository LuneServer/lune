package edge

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/config"
)

func TestACMERedirectHandlerDoesNotPanicOnChallengeProbe(t *testing.T) {
	cfg := config.Config{
		DataDir: t.TempDir(),
		Domain:  "lune.example.com",
	}
	_, issuer, cache := newACMEConfig(cfg, nil)
	defer cache.Stop()

	srv := New(cfg, http.NotFoundHandler(), nil)
	h := srv.newACMERedirectHandler(issuer)

	// An unauthenticated probe to /.well-known/acme-challenge/* when no challenge is active
	// must not panic (regression test for using certmagic.DefaultACME with nil config).
	req := httptest.NewRequest(http.MethodGet, "http://lune.example.com/.well-known/acme-challenge/probe-token", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusPermanentRedirect {
		t.Fatalf("status = %d, want 308", rec.Code)
	}
	if loc := rec.Header().Get("Location"); loc != "https://lune.example.com/.well-known/acme-challenge/probe-token" {
		t.Fatalf("Location = %q, want https redirect to configured domain", loc)
	}

	// Host header spoofing must still redirect to the configured domain.
	req2 := httptest.NewRequest(http.MethodGet, "http://evil.example.com/login", nil)
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if loc := rec2.Header().Get("Location"); loc != "https://lune.example.com/login" {
		t.Fatalf("spoofed Host redirect Location = %q, want https://lune.example.com/login", loc)
	}
}

func TestACMEDNS01ConfigDisablesHTTPChallenge(t *testing.T) {
	cfg := config.Config{
		DataDir:            t.TempDir(),
		Domain:             "lune.example.com",
		ACMEDNSProvider:    "cloudflare",
		CloudflareAPIToken: "test-token",
	}
	_, issuer, cache := newACMEConfig(cfg, nil)
	defer cache.Stop()

	if !issuer.DisableHTTPChallenge || !issuer.DisableTLSALPNChallenge || issuer.DNS01Solver == nil {
		t.Fatalf("expected DNS-01 solver enabled and HTTP/ALPN challenges disabled")
	}
}

func TestConnLimitListenerTrustedProxyExemptFromPerIPCap(t *testing.T) {
	rawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	defer rawLn.Close()

	ln := newConnLimitListenerWithOptions(rawLn, connLimitOptions{
		maxGlobal: 6,
		maxPerIP:  2,
		isTrustedPeer: func(addr netip.Addr) bool {
			return addr.IsLoopback()
		},
	})

	accepted := make(chan net.Conn, 10)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted <- c
		}
	}()

	var clients []net.Conn
	var servers []net.Conn
	defer func() {
		for _, c := range clients {
			_ = c.Close()
		}
		for _, c := range servers {
			_ = c.Close()
		}
	}()

	// Trusted loopback proxy should exceed maxPerIP=2 up to maxGlobal=6.
	for i := 0; i < 4; i++ {
		c, err := net.DialTimeout("tcp", rawLn.Addr().String(), time.Second)
		if err != nil {
			t.Fatalf("dial %d: %v", i, err)
		}
		clients = append(clients, c)
		select {
		case sc := <-accepted:
			servers = append(servers, sc)
		case <-time.After(time.Second):
			t.Fatalf("trusted proxy connection %d was blocked by per-IP cap", i)
		}
	}
}

func TestConnLimitListenerDropsPreTLSBlockedPeer(t *testing.T) {
	rawLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	defer rawLn.Close()

	ln := newConnLimitListenerWithOptions(rawLn, connLimitOptions{
		maxGlobal: 10,
		maxPerIP:  5,
		isBlockedPeer: func(addr netip.Addr) bool {
			return addr.IsLoopback()
		},
	})

	accepted := make(chan net.Conn, 1)
	go func() {
		c, err := ln.Accept()
		if err == nil {
			accepted <- c
		}
	}()

	c, err := net.DialTimeout("tcp", rawLn.Addr().String(), time.Second)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()

	_ = c.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buf := make([]byte, 1)
	if _, err := c.Read(buf); err == nil {
		t.Fatal("expected blocked peer connection to be closed immediately")
	}

	select {
	case sc := <-accepted:
		_ = sc.Close()
		t.Fatal("blocked peer should never be returned from Accept")
	default:
	}
}

func TestLANOnlyMiddlewareRejectsForwardingHeaders(t *testing.T) {
	h := lanOnlyMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}), nil)

	// Direct LAN peer without forwarding headers passes.
	okReq := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	okReq.RemoteAddr = "192.168.1.25:54321"
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("direct LAN peer expected 200, got %d", okRec.Code)
	}

	// Private peer carrying any forwarding header (reverse proxy still pointed at :5863) gets 404.
	for _, hdr := range []string{"X-Forwarded-For", "Forwarded", "X-Real-IP", "CF-Connecting-IP", "True-Client-IP", "Fly-Client-IP"} {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
		req.RemoteAddr = "172.18.0.2:54321"
		req.Header.Set(hdr, "203.0.113.9")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("LAN listener with %s expected 404, got %d", hdr, rec.Code)
		}
	}

	// Direct public IP gets 404.
	pubReq := httptest.NewRequest(http.MethodGet, "/api/v1/system/info", nil)
	pubReq.RemoteAddr = "203.0.113.9:54321"
	pubRec := httptest.NewRecorder()
	h.ServeHTTP(pubRec, pubReq)
	if pubRec.Code != http.StatusNotFound {
		t.Fatalf("public peer on LAN listener expected 404, got %d", pubRec.Code)
	}
}

func TestACMEExportModeUsesLoopbackAltPortAndCustomCA(t *testing.T) {
	cfg := config.Config{
		DataDir:           t.TempDir(),
		EdgeMode:          config.EdgeModeACME,
		Domain:            "lune.pebble.test",
		ACMECA:            "https://127.0.0.1:14000/dir",
		ACMECertExportDir: t.TempDir(),
	}
	_, issuer, cache := newACMEConfig(cfg, nil)
	defer cache.Stop()

	if issuer.CA != "https://127.0.0.1:14000/dir" {
		t.Fatalf("expected custom ACME CA, got %q", issuer.CA)
	}
	if issuer.ListenHost != "127.0.0.1" || issuer.AltHTTPPort != 5880 || !issuer.DisableTLSALPNChallenge {
		t.Fatalf("expected CertMagic off public :80/:443 in Airlock export mode, got host=%q altHTTP=%d disableALPN=%v",
			issuer.ListenHost, issuer.AltHTTPPort, issuer.DisableTLSALPNChallenge)
	}
}

func TestExportCertMagicPEMWithWildcardAndStrictSNI(t *testing.T) {
	cfg := config.Config{
		DataDir:            t.TempDir(),
		EdgeMode:           config.EdgeModeACME,
		Domain:             "k9x2m.example.com",
		ACMEWildcard:       true,
		ACMEDNSProvider:    "cloudflare",
		CloudflareAPIToken: "test-token",
	}
	magic, _, cache := newACMEConfig(cfg, nil)
	defer cache.Stop()

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "*.example.com"},
		DNSNames:     []string{"*.example.com"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("CreateCertificate: %v", err)
	}
	tlsCert := tls.Certificate{
		Certificate: [][]byte{der},
		PrivateKey:  priv,
	}
	if _, err := magic.CacheUnmanagedTLSCertificate(t.Context(), tlsCert, nil); err != nil {
		t.Fatalf("CacheUnmanagedTLSCertificate: %v", err)
	}

	// Exporting for the concrete subdomain must resolve and write the *.example.com PEM pair.
	exportDir := filepath.Join(t.TempDir(), "tls")
	if err := exportCertMagicPEM(magic, cfg.Domain, exportDir); err != nil {
		t.Fatalf("exportCertMagicPEM(wildcard): %v", err)
	}
	loaded, err := tls.LoadX509KeyPair(filepath.Join(exportDir, "cert.pem"), filepath.Join(exportDir, "key.pem"))
	if err != nil {
		t.Fatalf("LoadX509KeyPair exported wildcard cert: %v", err)
	}
	parsed, err := x509.ParseCertificate(loaded.Certificate[0])
	if err != nil {
		t.Fatalf("ParseCertificate: %v", err)
	}
	if err := parsed.VerifyHostname("k9x2m.example.com"); err != nil {
		t.Fatalf("exported wildcard cert does not match concrete domain: %v", err)
	}

	// strictSNIGetCertificate must accept ONLY the configured subdomain, rejecting bare IP and sibling subdomains.
	strict := strictSNIGetCertificate(cfg.Domain, magic.GetCertificate)
	if c, err := strict(&tls.ClientHelloInfo{ServerName: "k9x2m.example.com"}); err != nil || c == nil {
		t.Fatalf("expected matching SNI to succeed, got cert=%v err=%v", c, err)
	}
	if c, err := strict(&tls.ClientHelloInfo{ServerName: "other.example.com"}); err == nil || c != nil {
		t.Fatalf("expected sibling subdomain SNI to be rejected, got cert=%v err=%v", c, err)
	}
	if c, err := strict(&tls.ClientHelloInfo{ServerName: ""}); err == nil || c != nil {
		t.Fatalf("expected bare-IP (empty SNI) to be rejected, got cert=%v err=%v", c, err)
	}
}
