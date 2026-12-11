package notifications

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"time"
)

const (
	defaultHTTPTimeout = 10 * time.Second
	maxResponseBytes   = 64 * 1024
)

var (
	awsIPv6IMDS = netip.MustParseAddr("fd00:ec2::254")
	ipv4ThisNet = netip.MustParsePrefix("0.0.0.0/8")
)

// CheckAddress rejects outbound IP addresses that notification deliveries must never target
// (cloud metadata / link-local, "this network" 0.0.0.0/8, unspecified, multicast, or AWS IPv6 IMDS).
// Private LAN and loopback addresses remain permitted for admin-configured self-hosted ntfy,
// webhook receivers, or local SMTP relays.
func CheckAddress(ip net.IP) error {
	if ip == nil {
		return ErrAddressNotAllowed
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return ErrAddressNotAllowed
	}
	addr = addr.Unmap()
	switch {
	case !addr.IsValid(),
		addr.IsUnspecified(),
		addr.IsLinkLocalUnicast(),
		addr.IsLinkLocalMulticast(),
		addr.IsInterfaceLocalMulticast(),
		addr.IsMulticast(),
		ipv4ThisNet.Contains(addr),
		addr == awsIPv6IMDS:
		return ErrAddressNotAllowed
	}
	return nil
}

// GuardedDialContext resolves DNS and dials only IP addresses that pass CheckAddress,
// preventing DNS rebinding toward link-local/cloud metadata endpoints.
func GuardedDialContext(dialer *net.Dialer) func(ctx context.Context, network, addr string) (net.Conn, error) {
	if dialer == nil {
		dialer = &net.Dialer{Timeout: defaultHTTPTimeout, KeepAlive: 30 * time.Second}
	}
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range ips {
			if err := CheckAddress(ip.IP); err != nil {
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

func newGuardedHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: defaultHTTPTimeout, KeepAlive: 30 * time.Second}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           GuardedDialContext(dialer),
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   defaultHTTPTimeout,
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
