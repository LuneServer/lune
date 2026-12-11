package edge

import (
	"net"
	"net/netip"
	"sync"
)

const (
	defaultMaxConnsGlobal = 4096
	defaultMaxConnsPerIP  = 64
)

type connLimitOptions struct {
	maxGlobal     int
	maxPerIP      int
	isTrustedPeer func(netip.Addr) bool
	isBlockedPeer func(netip.Addr) bool
}

// connLimitListener wraps a net.Listener to cap both total concurrent connections
// and concurrent connections per remote IP, defending against connection-exhaustion DoS
// while leaving ample headroom for HTTP/2, poster grids, and household NATs.
//
// Trusted reverse-proxy peers may be exempted from the per-IP cap (while remaining
// subject to maxGlobal), and pre-TLS blocked peers may be dropped immediately on Accept.
type connLimitListener struct {
	net.Listener
	maxGlobal     int
	maxPerIP      int
	isTrustedPeer func(netip.Addr) bool
	isBlockedPeer func(netip.Addr) bool

	mu    sync.Mutex
	total int
	perIP map[string]int
}

func newConnLimitListener(inner net.Listener, maxGlobal, maxPerIP int) *connLimitListener {
	return newConnLimitListenerWithOptions(inner, connLimitOptions{
		maxGlobal: maxGlobal,
		maxPerIP:  maxPerIP,
	})
}

func newConnLimitListenerWithOptions(inner net.Listener, opts connLimitOptions) *connLimitListener {
	maxGlobal := opts.maxGlobal
	if maxGlobal <= 0 {
		maxGlobal = defaultMaxConnsGlobal
	}
	maxPerIP := opts.maxPerIP
	if maxPerIP <= 0 {
		maxPerIP = defaultMaxConnsPerIP
	}
	return &connLimitListener{
		Listener:      inner,
		maxGlobal:     maxGlobal,
		maxPerIP:      maxPerIP,
		isTrustedPeer: opts.isTrustedPeer,
		isBlockedPeer: opts.isBlockedPeer,
		perIP:         make(map[string]int),
	}
}

func (l *connLimitListener) Accept() (net.Conn, error) {
	for {
		c, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		addr, ip := extractRemoteAddr(c.RemoteAddr())
		if l.isBlockedPeer != nil && addr.IsValid() && l.isBlockedPeer(addr) {
			_ = c.Close()
			continue
		}
		exemptPerIP := l.isTrustedPeer != nil && addr.IsValid() && l.isTrustedPeer(addr)
		trackIP := ip
		if exemptPerIP {
			trackIP = ""
		}
		if !l.acquire(trackIP) {
			_ = c.Close()
			continue
		}
		return &trackedConn{
			Conn:     c,
			listener: l,
			ip:       trackIP,
		}, nil
	}
}

func (l *connLimitListener) acquire(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.total >= l.maxGlobal {
		return false
	}
	if ip != "" && l.perIP[ip] >= l.maxPerIP {
		return false
	}
	l.total++
	if ip != "" {
		l.perIP[ip]++
	}
	return true
}

func (l *connLimitListener) release(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.total > 0 {
		l.total--
	}
	if ip != "" {
		if n := l.perIP[ip]; n <= 1 {
			delete(l.perIP, ip)
		} else {
			l.perIP[ip] = n - 1
		}
	}
}

type trackedConn struct {
	net.Conn
	listener *connLimitListener
	ip       string
	once     sync.Once
}

func (c *trackedConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(func() {
		c.listener.release(c.ip)
	})
	return err
}

func extractRemoteAddr(addr net.Addr) (netip.Addr, string) {
	if addr == nil {
		return netip.Addr{}, ""
	}
	host, _, err := net.SplitHostPort(addr.String())
	if err != nil {
		host = addr.String()
	}
	if parsed, err := netip.ParseAddr(host); err == nil {
		unmapped := parsed.Unmap()
		return unmapped, unmapped.String()
	}
	return netip.Addr{}, host
}
