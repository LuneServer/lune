package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
)

func writeSelfSignedCert(t *testing.T, dir, host string) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: host},
		DNSNames:     []string{host},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("CreateCertificate: %v", err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatalf("MarshalECPrivateKey: %v", err)
	}
	certPath := filepath.Join(dir, "cert.pem")
	keyPath := filepath.Join(dir, "key.pem")
	_ = os.WriteFile(certPath, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	_ = os.WriteFile(keyPath, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600)
	return certPath, keyPath
}

func TestSNICertReloaderGuard(t *testing.T) {
	dir := t.TempDir()
	certPath, keyPath := writeSelfSignedCert(t, dir, "lune.example.com")
	rel := newSNICertReloader(certPath, keyPath, "lune.example.com", nil)

	// Bare IP (empty SNI) and wrong SNI must be rejected without leaking cert.
	for _, sni := range []string{"", "1.2.3.4", "evil.example.com"} {
		if cert, err := rel.GetCertificate(&tls.ClientHelloInfo{ServerName: sni}); err == nil || cert != nil {
			t.Fatalf("SNI %q expected rejection, got cert=%v err=%v", sni, cert != nil, err)
		}
	}
	// Matching SNI (case-insensitive) succeeds.
	if cert, err := rel.GetCertificate(&tls.ClientHelloInfo{ServerName: "LUNE.EXAMPLE.COM"}); err != nil || cert == nil {
		t.Fatalf("valid SNI failed: %v", err)
	}
}

func TestACMEPort80Handler(t *testing.T) {
	var upstreamHits int
	var seenAirlockHdr string
	h := acmePort80Handler("lune.example.com", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamHits++
		seenAirlockHdr = r.Header.Get(airlock.HeaderAirlockStamp)
		w.WriteHeader(http.StatusOK)
	}))

	// Bare-IP or wrong Host on :80 must return standard 404 without leaking the domain in a redirect.
	for _, host := range []string{"1.2.3.4", "evil.example.com", ""} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound || rec.Header().Get("Location") != "" {
			t.Fatalf("port 80 host %q expected 404 with no Location, got %d loc=%q", host, rec.Code, rec.Header().Get("Location"))
		}
	}

	// Valid ACME challenge with matching Host passes through with Airlock headers stripped.
	okReq := httptest.NewRequest(http.MethodGet, "/.well-known/acme-challenge/abc_123-XYZ", nil)
	okReq.Host = "lune.example.com"
	okReq.Header.Set(airlock.HeaderAirlockStamp, "forged")
	okRec := httptest.NewRecorder()
	h.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK || upstreamHits != 1 || seenAirlockHdr != "" {
		t.Fatalf("ACME challenge failed: code=%d hits=%d hdr=%q", okRec.Code, upstreamHits, seenAirlockHdr)
	}

	// Non-challenge, POST, or traversal with matching Host redirect to HTTPS without touching upstream.
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/"},
		{http.MethodGet, "/api/v1/system/info"},
		{http.MethodPost, "/.well-known/acme-challenge/abc"},
		{http.MethodGet, "/.well-known/acme-challenge/../secret"},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		req.Host = "lune.example.com"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusPermanentRedirect {
			t.Fatalf("%s %s expected 308 redirect, got %d", tc.method, tc.path, rec.Code)
		}
	}
	if upstreamHits != 1 {
		t.Fatalf("non-ACME paths hit upstream (%d hits)", upstreamHits)
	}
}

func TestHostGuard(t *testing.T) {
	h := hostGuard("lune.example.com", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }))
	for _, host := range []string{"1.2.3.4", "evil.example.com", ""} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("host %q expected 404, got %d", host, rec.Code)
		}
	}
	for _, host := range []string{"lune.example.com", "LUNE.EXAMPLE.COM:443"} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("host %q expected 200, got %d", host, rec.Code)
		}
	}
}

func TestConnLimit(t *testing.T) {
	raw, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer raw.Close()
	exempt := netip.MustParsePrefix("10.0.0.1/32")
	ln := newConnLimit(raw, 2, 1, &exempt)

	c1, err := net.Dial("tcp", raw.Addr().String())
	if err != nil {
		t.Fatalf("dial 1: %v", err)
	}
	defer c1.Close()
	srv1, err := ln.Accept()
	if err != nil {
		t.Fatalf("accept 1: %v", err)
	}
	defer srv1.Close()

	// Second connection from same non-exempt IP should be dropped by Accept.
	c2, err := net.Dial("tcp", raw.Addr().String())
	if err != nil {
		t.Fatalf("dial 2: %v", err)
	}
	defer c2.Close()
	go func() {
		_, _ = ln.Accept()
	}()
	_ = c2.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
	buf := make([]byte, 1)
	if _, err := c2.Read(buf); err == nil {
		t.Fatalf("expected second per-IP connection to be closed")
	}
}
