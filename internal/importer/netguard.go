package importer

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"time"
)

// ErrAddressNotAllowed is returned when a watch-state source URL resolves to an address the
// importer refuses to contact (link-local/cloud metadata, unspecified, multicast, or loopback
// for non-admins).
var ErrAddressNotAllowed = errors.New("server address is not allowed")

type loopbackAllowedKey struct{}

// WithLoopbackAllowed marks ctx so the importer may contact loopback addresses. Only admin
// requests set it: a Plex or Jellyfin server on the same host is a legitimate admin setup, but
// a member must not be able to reach services bound to the Lune host itself.
func WithLoopbackAllowed(ctx context.Context) context.Context {
	return context.WithValue(ctx, loopbackAllowedKey{}, true)
}

func loopbackAllowed(ctx context.Context) bool {
	v, _ := ctx.Value(loopbackAllowedKey{}).(bool)
	return v
}

// checkImportIP rejects addresses a watch-state source must never resolve to. Private LAN
// ranges stay allowed because Plex/Jellyfin/Emby normally live on the LAN.
func checkImportIP(ip net.IP, allowLoopback bool) error {
	switch {
	case ip == nil,
		ip.IsUnspecified(),
		ip.IsLinkLocalUnicast(),
		ip.IsLinkLocalMulticast(),
		ip.IsInterfaceLocalMulticast(),
		ip.IsMulticast():
		return ErrAddressNotAllowed
	case ip.IsLoopback() && !allowLoopback:
		return ErrAddressNotAllowed
	}
	return nil
}

// guardedDialContext resolves the host itself and only dials addresses that pass
// checkImportIP, so DNS answers (including rebinding) cannot steer requests elsewhere.
func guardedDialContext(dialer *net.Dialer) func(ctx context.Context, network, addr string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		allowLoop := loopbackAllowed(ctx)
		var lastErr error
		for _, ip := range ips {
			if err := checkImportIP(ip.IP, allowLoop); err != nil {
				lastErr = fmt.Errorf("%w: %s", err, ip.IP)
				continue
			}
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		if lastErr == nil {
			lastErr = fmt.Errorf("no addresses found for %s", host)
		}
		return nil, lastErr
	}
}

// newGuardedHTTPClient builds the importer's outbound client: address-checked dialing, no
// environment proxy (which would bypass the check), and no redirects (a redirect could point
// anywhere; a 3xx is reported as an upstream error instead).
func newGuardedHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           guardedDialContext(dialer),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: defaultHTTPTimeout,
	}
	return &http.Client{
		Timeout:   defaultHTTPTimeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}
