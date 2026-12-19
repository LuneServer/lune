package stream

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
)

// Limit reasons reported on PlaybackPlan.LimitedBy and ActiveStream.LimitedBy.
const (
	LimitedByClient       = "client"
	LimitedByUserCap      = "user_cap"
	LimitedByBudget       = "budget"
	LimitedByAuto         = "auto"
	LimitedByAutoStepDown = "auto_step_down"
)

// MaxRemoteBudgetMbps bounds the server-wide remote upload budget setting.
const MaxRemoteBudgetMbps = 100_000

var tailscaleCGNAT = netip.MustParsePrefix("100.64.0.0/10")

// IsRemoteForQuality reports whether a playback client at ip should be treated as outside the
// local network for quality limits (per-user remote cap, upload budget, auto quality).
//
// It differs from security.IsPrivateOrLocalIP in one way: Tailscale/CGNAT addresses
// (100.64.0.0/10) count as remote here. A tailnet peer is usually a phone or TV away from home on
// a mobile or hotel uplink, so it needs the same protection as a public address. A tailnet peer
// that is really on the LAN measures high throughput in the client probe and still gets Original.
// Insights and AdminLANOnly keep treating Tailscale as local. An unknown address counts as local,
// so a missing client IP never caps playback.
//
// A global IPv6 address inside a /64 assigned to one of the server's own interfaces is local: on a
// dual-stack LAN, home devices reach the server over their public IPv6 addresses. Behind a
// reverse proxy the client IP is only known when LUNE_TRUSTED_PROXIES trusts it; otherwise every
// client looks like the proxy's (usually LAN) address and no remote limits apply.
func IsRemoteForQuality(ip string) bool {
	addr, err := netip.ParseAddr(strings.TrimSpace(ip))
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	if tailscaleCGNAT.Contains(addr) {
		return true
	}
	if security.IsPrivateOrLocalIP(addr) {
		return false
	}
	return !sharesServerIPv6Prefix(addr)
}

// serverIPv6Prefixes returns the /64 prefixes of the server's global IPv6 addresses. Tests replace it.
var serverIPv6Prefixes = cachedInterfaceIPv6Prefixes

func sharesServerIPv6Prefix(addr netip.Addr) bool {
	if !addr.Is6() {
		return false
	}
	for _, p := range serverIPv6Prefixes() {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

var ifacePrefixCache struct {
	sync.Mutex
	at       time.Time
	prefixes []netip.Prefix
}

// cachedInterfaceIPv6Prefixes reads the interface addresses at most once a minute, so prefix
// changes (router renumbering) are picked up without a lookup per negotiation.
func cachedInterfaceIPv6Prefixes() []netip.Prefix {
	c := &ifacePrefixCache
	c.Lock()
	defer c.Unlock()
	if !c.at.IsZero() && time.Since(c.at) < time.Minute {
		return c.prefixes
	}
	c.at = time.Now()
	c.prefixes = nil
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	for _, a := range addrs {
		ipNet, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		addr, ok := netip.AddrFromSlice(ipNet.IP)
		if !ok || !addr.Is6() || addr.Is4In6() || !addr.IsGlobalUnicast() || security.IsPrivateOrLocalIP(addr) {
			continue
		}
		if p, err := addr.Prefix(64); err == nil {
			c.prefixes = append(c.prefixes, p)
		}
	}
	return c.prefixes
}

// remoteBudgetShare returns the bitrate a new remote session may use from the server-wide upload
// budget (bits/s), given what other active remote sessions already reserve. It returns 0 when no
// budget is set. The share never drops below RemoteBitrateFloor: a full budget lowers quality, it
// never refuses playback.
func remoteBudgetShare(budgetBps, reservedByOthers int64) int64 {
	if budgetBps <= 0 {
		return 0
	}
	share := budgetBps - reservedByOthers
	if share < RemoteBitrateFloor {
		share = RemoteBitrateFloor
	}
	return share
}

// effectiveRemoteLimit is min(client request, user cap, budget share), ignoring zero (no limit)
// values, and names the limit that bound. A tie goes to the client, since the server did not need
// to lower anything the client asked for.
func effectiveRemoteLimit(clientMax, userCap, budgetShare int64) (int64, string) {
	limit, by := clientMax, ""
	if clientMax > 0 {
		by = LimitedByClient
	}
	if userCap > 0 && (limit == 0 || userCap < limit) {
		limit, by = userCap, LimitedByUserCap
	}
	if budgetShare > 0 && (limit == 0 || budgetShare < limit) {
		limit, by = budgetShare, LimitedByBudget
	}
	return limit, by
}

// streamReservation is the upload bandwidth an active session is expected to use: the source
// bitrate when it plays the source as is, or its bitrate limit when that forced a transcode.
func streamReservation(st *ActiveStream) int64 {
	if st.MaxBitrate > 0 && (st.Bitrate == 0 || st.MaxBitrate < st.Bitrate) {
		return st.MaxBitrate
	}
	return st.Bitrate
}

// remoteReservedLocked sums the reservations of remote sessions seen within
// PlaybackActivityWindow, skipping the sessions a new negotiation is about to replace.
// Callers hold s.mu.
func (s *Service) remoteReservedLocked(now time.Time, skip func(*ActiveStream) bool) int64 {
	cutoff := now.Add(-PlaybackActivityWindow)
	var total int64
	for _, st := range s.active {
		if !st.Remote || !st.LastSeenAt.After(cutoff) || (skip != nil && skip(st)) {
			continue
		}
		total += streamReservation(st)
	}
	return total
}

// RemoteBudgetMbps returns the server-wide remote upload budget (0 = off).
func (s *Service) RemoteBudgetMbps() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.remoteBudgetMbps
}

// applyQualityLimits folds the remote quality limits into caps and reports which limit lowered
// quality below the source ("" when the source plays as is). For remote sessions the bitrate
// limit becomes min(client request, user remote cap, upload budget share). When a server limit
// (user cap or budget) binds below the source bitrate, it also lowers MaxHeight to the matching
// ladder rung, so a 4K source squeezed to 8 Mbps is sent at 720p rather than as a starved 4K picture.
//
// When the server cannot transcode (no FFmpeg, transcode limits reached), server limits are
// skipped and auto (client heuristic) limits are dropped, so playback falls back to the original
// exactly as before instead of failing. A manual client limit is left alone.
func (s *Service) applyQualityLimits(ctx context.Context, user store.User, item store.MediaItem, caps ClientCapabilities, remote, canTranscode bool, clientName, clientIP string) (ClientCapabilities, string) {
	auto := caps.QualityReason == LimitedByAuto || caps.QualityReason == LimitedByAutoStepDown
	if !canTranscode {
		if auto {
			caps.MaxBitrate, caps.MaxHeight, caps.ForceTranscode = 0, 0, false
		}
		return caps, clientLimitReason(caps, item)
	}
	if !remote {
		if auto {
			// A cached client probe can be stale (a laptop that just came home): auto limits only
			// make sense for remote sessions.
			caps.MaxBitrate, caps.MaxHeight = 0, 0
		}
		return caps, clientLimitReason(caps, item)
	}

	userCap := s.remoteUserCap(ctx, user)
	var share int64
	s.mu.Lock()
	if budget := int64(s.remoteBudgetMbps) * 1_000_000; budget > 0 {
		// The share is read here, but the session only reserves it once Negotiate registers it, so
		// two remote negotiations in that window can both see the same free budget. The overshoot
		// lasts until one of them renegotiates; the budget is off by default and already allowed to
		// oversubscribe at the floor, so this is accepted rather than reserved atomically.
		reserved := s.remoteReservedLocked(s.now().UTC(), func(st *ActiveStream) bool {
			// The session this negotiation replaces (seek, quality or audio change) frees its share.
			return replacesSession(st, user.ID, item.ID, clientName, clientIP)
		})
		share = remoteBudgetShare(budget, reserved)
	}
	s.mu.Unlock()

	limit, by := effectiveRemoteLimit(caps.MaxBitrate, userCap, share)
	caps.MaxBitrate = limit
	if by == LimitedByUserCap || by == LimitedByBudget {
		if item.Bitrate == 0 || item.Bitrate <= limit {
			// The source already fits: it plays as is, so nothing was lowered.
			return caps, ""
		}
		if h := heightForBitrate(limit); h > 0 && (caps.MaxHeight == 0 || h < caps.MaxHeight) && (item.VideoHeight == 0 || h < item.VideoHeight) {
			caps.MaxHeight = h
		}
		return caps, by
	}
	return caps, clientLimitReason(caps, item)
}

// clientLimitReason reports "client", "auto" or "auto_step_down" when the client's own limit
// lowers quality below the source, and "" otherwise.
func clientLimitReason(caps ClientCapabilities, item store.MediaItem) string {
	lowered := caps.ForceTranscode ||
		(caps.MaxBitrate > 0 && item.Bitrate > caps.MaxBitrate) ||
		(caps.MaxHeight > 0 && item.VideoHeight > caps.MaxHeight)
	if !lowered {
		return ""
	}
	switch caps.QualityReason {
	case LimitedByAuto, LimitedByAutoStepDown:
		return caps.QualityReason
	default:
		return LimitedByClient
	}
}

// remoteUserCap returns the user's remote bitrate cap. A managed household profile without its
// own cap uses its owner's.
func (s *Service) remoteUserCap(ctx context.Context, user store.User) int64 {
	if user.RemoteMaxBitrate > 0 || !user.IsManaged() {
		return user.RemoteMaxBitrate
	}
	owner, err := s.store.GetUserByID(ctx, user.OwnerID)
	if err != nil {
		return 0
	}
	return owner.RemoteMaxBitrate
}
