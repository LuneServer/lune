package stream

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// stubServerIPv6Prefixes makes the server's own IPv6 prefixes deterministic for a test.
func stubServerIPv6Prefixes(t *testing.T, prefixes ...string) {
	t.Helper()
	parsed := make([]netip.Prefix, 0, len(prefixes))
	for _, p := range prefixes {
		parsed = append(parsed, netip.MustParsePrefix(p))
	}
	prev := serverIPv6Prefixes
	serverIPv6Prefixes = func() []netip.Prefix { return parsed }
	t.Cleanup(func() { serverIPv6Prefixes = prev })
}

func TestIsRemoteForQuality(t *testing.T) {
	stubServerIPv6Prefixes(t)
	cases := map[string]bool{
		"":                false, // unknown address never caps
		"not-an-ip":       false,
		"127.0.0.1":       false,
		"192.168.1.20":    false,
		"10.0.0.5":        false,
		"172.16.4.4":      false,
		"fd00::1":         false,
		"fe80::1":         false,
		"::ffff:10.0.0.9": false,
		"100.101.102.103": true, // Tailscale/CGNAT counts as remote for quality only
		"203.0.113.7":     true,
		"8.8.8.8":         true,
		"2001:db8::1":     true,
	}
	for ip, want := range cases {
		if got := IsRemoteForQuality(ip); got != want {
			t.Errorf("IsRemoteForQuality(%q) = %v, want %v", ip, got, want)
		}
	}
}

func TestIsRemoteForQuality_ServerIPv6Prefix(t *testing.T) {
	// The server holds 2001:db8:1:2::10/64 on its LAN interface.
	stubServerIPv6Prefixes(t, "2001:db8:1:2::/64")
	cases := map[string]bool{
		"2001:db8:1:2::99":                 false, // same /64 as the server: a home device on its global IPv6
		"2001:db8:1:2:aaaa:bbbb:cccc:dddd": false,
		"2001:db8:1:3::1":                  true, // the next /64 over is not the server's LAN
		"2001:db8:9::1":                    true,
		"203.0.113.7":                      true, // IPv4 is unaffected
		"192.168.1.20":                     false,
	}
	for ip, want := range cases {
		if got := IsRemoteForQuality(ip); got != want {
			t.Errorf("IsRemoteForQuality(%q) = %v, want %v", ip, got, want)
		}
	}
}

func TestCachedInterfaceIPv6Prefixes(t *testing.T) {
	for _, p := range cachedInterfaceIPv6Prefixes() {
		if p.Bits() != 64 || !p.Addr().Is6() || p != p.Masked() {
			t.Fatalf("interface prefix %v: want a masked IPv6 /64", p)
		}
	}
}

func TestRemoteBudgetShare(t *testing.T) {
	floor := RemoteBitrateFloor
	cases := []struct {
		budget, reserved, want int64
	}{
		{0, 0, 0},                            // budget off
		{0, 50_000_000, 0},                   // budget off ignores usage
		{20_000_000, 0, 20_000_000},          // first remote stream gets it all
		{20_000_000, 12_000_000, 8_000_000},  // gets what is left
		{20_000_000, 19_500_000, floor},      // floor, never refused
		{20_000_000, 40_000_000, floor},      // oversubscribed: still the floor
		{500_000, 0, floor},                  // tiny budget: floor
		{30_000_000, 29_999_999, floor},      // just under: floor
		{30_000_000, 10_000_000, 20_000_000}, // plain subtraction
	}
	for _, c := range cases {
		if got := remoteBudgetShare(c.budget, c.reserved); got != c.want {
			t.Errorf("remoteBudgetShare(%d, %d) = %d, want %d", c.budget, c.reserved, got, c.want)
		}
	}
}

func TestEffectiveRemoteLimit(t *testing.T) {
	cases := []struct {
		name                   string
		client, userCap, share int64
		want                   int64
		by                     string
	}{
		{"nothing", 0, 0, 0, 0, ""},
		{"client only", 10_000_000, 0, 0, 10_000_000, LimitedByClient},
		{"user cap only", 0, 8_000_000, 0, 8_000_000, LimitedByUserCap},
		{"budget only", 0, 0, 6_000_000, 6_000_000, LimitedByBudget},
		{"user cap below client", 20_000_000, 8_000_000, 0, 8_000_000, LimitedByUserCap},
		{"client below user cap", 4_000_000, 8_000_000, 0, 4_000_000, LimitedByClient},
		{"budget below all", 20_000_000, 10_000_000, 3_000_000, 3_000_000, LimitedByBudget},
		{"user cap below budget", 0, 4_000_000, 10_000_000, 4_000_000, LimitedByUserCap},
		{"tie goes to client", 8_000_000, 8_000_000, 8_000_000, 8_000_000, LimitedByClient},
		{"tie cap and budget goes to cap", 0, 8_000_000, 8_000_000, 8_000_000, LimitedByUserCap},
	}
	for _, c := range cases {
		got, by := effectiveRemoteLimit(c.client, c.userCap, c.share)
		if got != c.want || by != c.by {
			t.Errorf("%s: effectiveRemoteLimit(%d, %d, %d) = (%d, %q), want (%d, %q)", c.name, c.client, c.userCap, c.share, got, by, c.want, c.by)
		}
	}
}

func TestHeightForBitrate(t *testing.T) {
	cases := map[int64]int{
		0:          0,
		300_000:    360, // below the floor: lowest rung
		700_000:    360,
		1_499_999:  360,
		1_500_000:  480,
		3_999_999:  480,
		4_000_000:  720,
		8_000_000:  720,
		10_000_000: 1080,
		20_000_000: 1080,
		39_999_999: 1080,
		40_000_000: 2160,
		80_000_000: 2160,
	}
	for bps, want := range cases {
		if got := heightForBitrate(bps); got != want {
			t.Errorf("heightForBitrate(%d) = %d, want %d", bps, got, want)
		}
	}
}

func TestSnapBitrateToLadder(t *testing.T) {
	cases := map[int64]int64{
		0:          0,
		-1:         0,
		500_000:    700_000, // below the floor: the floor
		1_500_000:  1_500_000,
		3_000_000:  1_500_000, // an old in-between value snaps down to the rung under it
		8_000_000:  4_000_000,
		12_000_000: 10_000_000,
		60_000_000: 40_000_000,
	}
	for in, want := range cases {
		if got := SnapBitrateToLadder(in); got != want {
			t.Errorf("SnapBitrateToLadder(%d) = %d, want %d", in, got, want)
		}
	}
}

// TestQualityLadderMatchesWebClient keeps the web player's copy of the ladder identical to
// QualityLadder, so menu labels, Auto picks and server limits always use the same numbers.
func TestQualityLadderMatchesWebClient(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "web", "src", "lib", "autoQuality.ts"))
	if err != nil {
		t.Fatalf("read web ladder: %v", err)
	}
	re := regexp.MustCompile(`\{ id: '([^']+)', label: '([^']+)', width: (\d+), height: (\d+), maxBitrate: ([\d_]+) \}`)
	matches := re.FindAllStringSubmatch(string(raw), -1)
	if len(matches) != len(QualityLadder) {
		t.Fatalf("web ladder has %d rungs, server has %d", len(matches), len(QualityLadder))
	}
	for i, m := range matches {
		r := QualityLadder[i]
		bitrate, _ := strconv.ParseInt(strings.ReplaceAll(m[5], "_", ""), 10, 64)
		w, _ := strconv.Atoi(m[3])
		h, _ := strconv.Atoi(m[4])
		if m[1] != r.ID || m[2] != r.Label || w != r.Width || h != r.Height || bitrate != r.Bitrate {
			t.Errorf("rung %d: web {%s %q %d %d %d} != server {%s %q %d %d %d}", i, m[1], m[2], w, h, bitrate, r.ID, r.Label, r.Width, r.Height, r.Bitrate)
		}
	}
}

func TestStreamReservation(t *testing.T) {
	cases := []struct {
		maxBitrate, bitrate, want int64
	}{
		{0, 12_000_000, 12_000_000},          // plays the source uncapped
		{20_000_000, 12_000_000, 12_000_000}, // cap above source: source as is
		{8_000_000, 60_000_000, 8_000_000},   // cap forced a transcode
		{8_000_000, 0, 8_000_000},            // unknown source bitrate
	}
	for _, c := range cases {
		if got := streamReservation(&ActiveStream{MaxBitrate: c.maxBitrate, Bitrate: c.bitrate}); got != c.want {
			t.Errorf("streamReservation(max=%d, src=%d) = %d, want %d", c.maxBitrate, c.bitrate, got, c.want)
		}
	}
}

// setupRemoteQualityTest returns a service whose transcoder counts as available (no real FFmpeg
// runs during negotiation) and a 4K 60 Mbps H.264 MP4 the client can Direct Play.
func setupRemoteQualityTest(t *testing.T) (*Service, *store.Store, store.User, store.MediaItem) {
	t.Helper()
	svc, db, user, item, _ := setupStreamHardeningTest(t)
	svc.transcoder.ffmpegBin = "/usr/bin/true"
	item.Bitrate = 60_000_000
	item.VideoWidth = 3840
	item.VideoHeight = 2160
	if err := db.UpsertMediaItem(context.Background(), item); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	return svc, db, user, item
}

func webCaps() ClientCapabilities {
	return ClientCapabilities{
		Containers:  []string{"mp4"},
		VideoCodecs: []string{"h264"},
		AudioCodecs: []string{"aac"},
		ClientName:  "Lune Web",
	}
}

func setRemoteCap(t *testing.T, db *store.Store, user *store.User, bps int64) {
	t.Helper()
	if err := db.AdminUpdateUser(context.Background(), user.ID, store.AdminUserUpdate{RemoteMaxBitrate: &bps}); err != nil {
		t.Fatalf("AdminUpdateUser: %v", err)
	}
	u, err := db.GetUserByID(context.Background(), user.ID)
	if err != nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	if u.RemoteMaxBitrate != bps {
		t.Fatalf("remote_max_bitrate round trip = %d, want %d", u.RemoteMaxBitrate, bps)
	}
	*user = u
}

func TestNegotiate_RemoteUserCapForcesCheapestTranscode(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	setRemoteCap(t, db, &user, 8_000_000)
	ctx := context.Background()

	// LAN: never capped by the remote cap.
	plan, err := svc.Negotiate(ctx, user, item.ID, webCaps(), "192.168.1.20")
	if err != nil {
		t.Fatalf("Negotiate LAN: %v", err)
	}
	if plan.Remote || plan.Mode != "direct" || plan.LimitBitrate != 0 || plan.LimitedBy != "" {
		t.Fatalf("LAN plan = remote %v mode %q limit %d by %q; want direct, uncapped", plan.Remote, plan.Mode, plan.LimitBitrate, plan.LimitedBy)
	}
	if !plan.CanTranscode {
		t.Fatalf("expected can_transcode on a server with FFmpeg")
	}

	// Remote: the 8 Mbps cap is below the 60 Mbps source, so it transcodes at 8 Mbps / 720p.
	plan, err = svc.Negotiate(ctx, user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate remote: %v", err)
	}
	if !plan.Remote || plan.Mode != "transcode" || plan.LimitBitrate != 8_000_000 || plan.LimitedBy != LimitedByUserCap {
		t.Fatalf("remote plan = remote %v mode %q limit %d by %q; want transcode at 8 Mbps by user_cap", plan.Remote, plan.Mode, plan.LimitBitrate, plan.LimitedBy)
	}
	st := svc.activeStream(t, plan.SessionID)
	if st.MaxBitrate != 8_000_000 || st.MaxHeight != 720 || !st.Remote || st.LimitedBy != LimitedByUserCap {
		t.Fatalf("active stream = max %d height %d remote %v by %q; want 8 Mbps, 720p, remote, user_cap", st.MaxBitrate, st.MaxHeight, st.Remote, st.LimitedBy)
	}

	// A client request below the cap wins and is reported as the client's (or auto's) choice.
	caps := webCaps()
	caps.MaxBitrate = 4_000_000
	caps.QualityReason = LimitedByAutoStepDown
	plan, err = svc.Negotiate(ctx, user, item.ID, caps, "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate step-down: %v", err)
	}
	if plan.LimitBitrate != 4_000_000 || plan.LimitedBy != LimitedByAutoStepDown {
		t.Fatalf("step-down plan limit %d by %q; want 4 Mbps by auto_step_down", plan.LimitBitrate, plan.LimitedBy)
	}
}

func TestNegotiate_RemoteCapKeepsDirectPlayWhenSourceFits(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	item.Bitrate = 6_000_000
	if err := db.UpsertMediaItem(context.Background(), item); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	setRemoteCap(t, db, &user, 8_000_000)

	plan, err := svc.Negotiate(context.Background(), user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.Mode != "direct" || plan.LimitedBy != "" || plan.LimitBitrate != 8_000_000 {
		t.Fatalf("plan mode %q by %q limit %d; want direct play, not limited, limit 8 Mbps", plan.Mode, plan.LimitedBy, plan.LimitBitrate)
	}
	if st := svc.activeStream(t, plan.SessionID); st.MaxHeight != 0 {
		t.Fatalf("source fits, so no height limit expected; got %d", st.MaxHeight)
	}
}

func TestNegotiate_RemoteBudgetShare(t *testing.T) {
	svc, _, user, item := setupRemoteQualityTest(t)
	svc.mu.Lock()
	svc.remoteBudgetMbps = 20
	now := svc.now().UTC()
	// Another remote viewer is using 15 Mbps; a stale one (outside the activity window) and a LAN
	// one don't count.
	svc.active["other"] = &ActiveStream{SessionID: "other", UserID: "u2", ItemID: "x", Remote: true, Bitrate: 15_000_000, LastSeenAt: now}
	svc.active["stale"] = &ActiveStream{SessionID: "stale", UserID: "u3", ItemID: "y", Remote: true, Bitrate: 50_000_000, LastSeenAt: now.Add(-time.Hour)}
	svc.active["lan"] = &ActiveStream{SessionID: "lan", UserID: "u4", ItemID: "z", Remote: false, Bitrate: 50_000_000, LastSeenAt: now}
	svc.mu.Unlock()
	ctx := context.Background()

	plan, err := svc.Negotiate(ctx, user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.LimitBitrate != 5_000_000 || plan.LimitedBy != LimitedByBudget || plan.Mode != "transcode" {
		t.Fatalf("plan limit %d by %q mode %q; want 5 Mbps by budget, transcode", plan.LimitBitrate, plan.LimitedBy, plan.Mode)
	}
	if st := svc.activeStream(t, plan.SessionID); st.MaxHeight != 720 {
		t.Fatalf("5 Mbps budget share should cap at 720p, got %d", st.MaxHeight)
	}

	// Renegotiating the same viewing (seek) frees its own share instead of counting it twice.
	plan, err = svc.Negotiate(ctx, user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate again: %v", err)
	}
	if plan.LimitBitrate != 5_000_000 {
		t.Fatalf("renegotiated share = %d, want 5 Mbps", plan.LimitBitrate)
	}

	// Full budget: a new remote viewer still plays, at the floor.
	svc.mu.Lock()
	svc.active["other"].Bitrate = 40_000_000
	svc.mu.Unlock()
	plan, err = svc.Negotiate(ctx, user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate with full budget must not fail: %v", err)
	}
	if plan.LimitBitrate != RemoteBitrateFloor || plan.LimitedBy != LimitedByBudget {
		t.Fatalf("full budget plan limit %d by %q; want floor by budget", plan.LimitBitrate, plan.LimitedBy)
	}

	// LAN viewers ignore the budget.
	plan, err = svc.Negotiate(ctx, user, item.ID, webCaps(), "10.0.0.9")
	if err != nil {
		t.Fatalf("Negotiate LAN: %v", err)
	}
	if plan.Mode != "direct" || plan.LimitBitrate != 0 {
		t.Fatalf("LAN plan mode %q limit %d; want direct, uncapped", plan.Mode, plan.LimitBitrate)
	}
}

func TestNegotiate_ManagedProfileUsesOwnerRemoteCap(t *testing.T) {
	svc, db, owner, item := setupRemoteQualityTest(t)
	setRemoteCap(t, db, &owner, 4_000_000)
	ctx := context.Background()
	profile := store.User{ID: "profile-1", Username: "alice-kid", DisplayName: "Kid", Role: "member", AllLibraries: true, OwnerID: owner.ID}
	if err := db.CreateUser(ctx, profile); err != nil {
		t.Fatalf("CreateUser profile: %v", err)
	}
	profile, err := db.GetUserByID(ctx, profile.ID)
	if err != nil {
		t.Fatalf("GetUserByID: %v", err)
	}
	plan, err := svc.Negotiate(ctx, profile, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.LimitBitrate != 4_000_000 || plan.LimitedBy != LimitedByUserCap {
		t.Fatalf("profile plan limit %d by %q; want owner's 4 Mbps cap", plan.LimitBitrate, plan.LimitedBy)
	}
}

func TestNegotiate_NoLimitsWithoutFFmpeg(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	svc.transcoder.ffmpegBin = ""
	setRemoteCap(t, db, &user, 4_000_000)
	svc.mu.Lock()
	svc.remoteBudgetMbps = 5
	svc.mu.Unlock()

	caps := webCaps()
	caps.MaxBitrate = 700_000
	caps.QualityReason = LimitedByAuto
	plan, err := svc.Negotiate(context.Background(), user, item.ID, caps, "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.Mode != "direct" || plan.LimitedBy != "" || plan.LimitBitrate != 0 || plan.CanTranscode || plan.TranscodeEnabled {
		t.Fatalf("no-FFmpeg plan mode %q by %q limit %d can_transcode %v; want direct, unlimited", plan.Mode, plan.LimitedBy, plan.LimitBitrate, plan.CanTranscode)
	}
}

func TestNegotiate_NoLimitsWhenTranscodeSlotsFull(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	setRemoteCap(t, db, &user, 4_000_000)
	svc.transcoder.mu.Lock()
	svc.transcoder.maxGlobal = 1
	done := make(chan struct{})
	close(done)
	svc.transcoder.sessions["busy"] = &transcodeSession{id: "busy", userID: "someone", dir: t.TempDir(), cancel: func() {}, done: done, lastAccess: time.Now()}
	svc.transcoder.mu.Unlock()

	plan, err := svc.Negotiate(context.Background(), user, item.ID, webCaps(), "203.0.113.7")
	if err != nil {
		t.Fatalf("a cap must never turn into a transcode-limit error: %v", err)
	}
	if plan.Mode != "direct" || plan.LimitedBy != "" || plan.CanTranscode {
		t.Fatalf("slots-full plan mode %q by %q can_transcode %v; want the original, unlimited", plan.Mode, plan.LimitedBy, plan.CanTranscode)
	}
}

// holdTranscodeSlot registers a running transcode session for id, as FFmpeg would once the
// client fetched the playlist.
func holdTranscodeSlot(t *testing.T, svc *Service, id, userID string) {
	t.Helper()
	done := make(chan struct{})
	close(done)
	svc.transcoder.mu.Lock()
	svc.transcoder.sessions[id] = &transcodeSession{id: id, userID: userID, dir: t.TempDir(), cancel: func() {}, done: done, lastAccess: time.Now()}
	svc.transcoder.mu.Unlock()
}

func TestNegotiate_RenegotiationFreesItsOwnTranscodeSlot(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	setRemoteCap(t, db, &user, 8_000_000)
	svc.transcoder.mu.Lock()
	svc.transcoder.maxUser = 1
	svc.transcoder.mu.Unlock()
	ctx := context.Background()
	const remoteIP = "203.0.113.7"

	plan, err := svc.Negotiate(ctx, user, item.ID, webCaps(), remoteIP)
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.Mode != "transcode" || plan.LimitedBy != LimitedByUserCap {
		t.Fatalf("first plan mode %q by %q; want transcode by user_cap", plan.Mode, plan.LimitedBy)
	}
	holdTranscodeSlot(t, svc, plan.SessionID, user.ID)

	// A seek renegotiates while the old session still holds the only slot: the cap must stay.
	for i := 0; i < 3; i++ {
		caps := webCaps()
		pos := int64(60_000 * (i + 1))
		caps.StartPositionMS = &pos
		next, err := svc.Negotiate(ctx, user, item.ID, caps, remoteIP)
		if err != nil {
			t.Fatalf("seek %d: %v", i, err)
		}
		if !next.CanTranscode || next.Mode != "transcode" || next.LimitBitrate != 8_000_000 || next.LimitedBy != LimitedByUserCap {
			t.Fatalf("seek %d plan can %v mode %q limit %d by %q; want the cap kept", i, next.CanTranscode, next.Mode, next.LimitBitrate, next.LimitedBy)
		}
		svc.transcoder.mu.Lock()
		_, stillRunning := svc.transcoder.sessions[plan.SessionID]
		svc.transcoder.mu.Unlock()
		if stillRunning {
			t.Fatalf("seek %d: the replaced session should have been stopped", i)
		}
		holdTranscodeSlot(t, svc, next.SessionID, user.ID)
		plan = next
	}

	// An auto step-down is a lower plan, not the uncapped original.
	caps := webCaps()
	caps.MaxBitrate = 4_000_000
	caps.MaxHeight = 720
	caps.QualityReason = LimitedByAutoStepDown
	step, err := svc.Negotiate(ctx, user, item.ID, caps, remoteIP)
	if err != nil {
		t.Fatalf("step-down: %v", err)
	}
	if !step.CanTranscode || step.Mode != "transcode" || step.LimitBitrate != 4_000_000 || step.LimitedBy != LimitedByAutoStepDown {
		t.Fatalf("step-down plan can %v mode %q limit %d by %q; want 4 Mbps by auto_step_down", step.CanTranscode, step.Mode, step.LimitBitrate, step.LimitedBy)
	}
	holdTranscodeSlot(t, svc, step.SessionID, user.ID)

	// A different client of the same user is not replaced, so its slot still counts.
	other := webCaps()
	other.ClientName = "Lune TV"
	tv, err := svc.Negotiate(ctx, user, item.ID, other, remoteIP)
	if err != nil {
		t.Fatalf("other client: %v", err)
	}
	if tv.CanTranscode || tv.Mode != "direct" || tv.LimitedBy != "" {
		t.Fatalf("other client plan can %v mode %q by %q; want the original while the slot is busy", tv.CanTranscode, tv.Mode, tv.LimitedBy)
	}
}

func TestNegotiate_LowRungTranscodeDoesNotCopyAudio(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	item.AudioCodec = "ac3"
	item.AudioChannels = 6
	if err := db.UpsertMediaItem(context.Background(), item); err != nil {
		t.Fatalf("UpsertMediaItem: %v", err)
	}
	caps := webCaps()
	caps.AudioCodecs = []string{"aac", "ac3"}
	caps.MaxAudioChannels = 6

	for _, tc := range []struct {
		capBps    int64
		wantCopy  bool
		wantAudio string
	}{
		{8_000_000, true, ""},
		{4_000_000, false, "-ac 2 -b:a 192k"},
		{700_000, false, "-ac 2 -b:a 128k"},
	} {
		setRemoteCap(t, db, &user, tc.capBps)
		plan, err := svc.Negotiate(context.Background(), user, item.ID, caps, "203.0.113.7")
		if err != nil {
			t.Fatalf("cap %d: %v", tc.capBps, err)
		}
		if plan.Mode != "transcode" || plan.AudioCopy != tc.wantCopy {
			t.Fatalf("cap %d: mode %q audio_copy %v; want transcode with audio_copy %v", tc.capBps, plan.Mode, plan.AudioCopy, tc.wantCopy)
		}
		if st := svc.activeStream(t, plan.SessionID); st.AudioCopy != tc.wantCopy {
			t.Fatalf("cap %d: stored audio_copy %v, want %v", tc.capBps, st.AudioCopy, tc.wantCopy)
		}
		if tc.wantAudio == "" {
			continue
		}
		args := strings.Join(svc.transcoder.buildFFmpegArgs(item.FilePath, t.TempDir(), TranscodeOptions{
			Mode:             "transcode",
			VideoCodec:       "h264",
			AudioCodec:       "ac3",
			AudioChannels:    6,
			MaxAudioChannels: 6,
			MaxBitrate:       tc.capBps,
		}), " ")
		if !strings.Contains(args, "-c:a aac "+tc.wantAudio) {
			t.Fatalf("cap %d: want stereo AAC %q, got: %s", tc.capBps, tc.wantAudio, args)
		}
	}
}

func TestNegotiate_TranscodingOff(t *testing.T) {
	svc, db, user, item := setupRemoteQualityTest(t)
	setRemoteCap(t, db, &user, 4_000_000)
	cfg := svc.transcoder.GetConfig()
	cfg.TranscodingEnabled = false
	svc.transcoder.UpdateConfig(cfg)
	if svc.GetStreamingConfig().TranscodingEnabled {
		t.Fatalf("GetStreamingConfig should report transcoding off")
	}
	ctx := context.Background()

	// Caps, forced quality and burn-in requests are ignored: the original plays.
	caps := webCaps()
	caps.MaxBitrate = 4_000_000
	caps.MaxHeight = 0
	caps.ForceTranscode = true
	caps.BurnSubtitleStreamIdx = intPtr(3)
	plan, err := svc.Negotiate(ctx, user, item.ID, caps, "203.0.113.7")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.Mode != "direct" || plan.LimitedBy != "" || plan.LimitBitrate != 0 || plan.CanTranscode || plan.TranscodeEnabled || plan.BurnSubtitleStreamIdx != nil {
		t.Fatalf("transcoding-off plan mode %q by %q limit %d can %v enabled %v; want direct, unlimited, no transcode", plan.Mode, plan.LimitedBy, plan.LimitBitrate, plan.CanTranscode, plan.TranscodeEnabled)
	}

	// A web quality pick carries max_height with it; with transcoding off the pick is ignored as a
	// whole and the original plays, instead of the height turning into a 422.
	for _, reason := range []string{"", LimitedByAuto} {
		caps = webCaps()
		caps.MaxBitrate = 4_000_000
		caps.MaxHeight = 720
		caps.ForceTranscode = reason == ""
		caps.QualityReason = reason
		plan, err = svc.Negotiate(ctx, user, item.ID, caps, "203.0.113.7")
		if err != nil {
			t.Fatalf("Negotiate quality pick (reason %q): %v", reason, err)
		}
		if plan.Mode != "direct" || plan.LimitedBy != "" {
			t.Fatalf("quality pick (reason %q) with transcoding off: mode %q by %q; want the original", reason, plan.Mode, plan.LimitedBy)
		}
	}

	// A max_height sent on its own is a device limit and still applies.
	caps = webCaps()
	caps.MaxHeight = 1080
	if _, err := svc.Negotiate(ctx, user, item.ID, caps, "192.168.1.20"); !errors.Is(err, ErrVideoTranscodeOff) {
		t.Fatalf("a device max_height below the 4K source should need a transcode, got %v", err)
	}

	// Direct Stream with audio conversion is still allowed (container + audio the client can't take).
	caps = webCaps()
	caps.Containers = []string{"webm"}
	caps.AudioCodecs = []string{"opus"}
	plan, err = svc.Negotiate(ctx, user, item.ID, caps, "192.168.1.20")
	if err != nil {
		t.Fatalf("Negotiate remux: %v", err)
	}
	if plan.Mode != "remux" || !plan.VideoCopy || plan.AudioCopy {
		t.Fatalf("plan mode %q video_copy %v audio_copy %v; want remux with audio conversion", plan.Mode, plan.VideoCopy, plan.AudioCopy)
	}

	// A file the device cannot decode fails with the clear transcoding-off error.
	caps = webCaps()
	caps.VideoCodecs = []string{"vp9"}
	if _, err := svc.Negotiate(ctx, user, item.ID, caps, "192.168.1.20"); !errors.Is(err, ErrVideoTranscodeOff) {
		t.Fatalf("expected ErrVideoTranscodeOff for an undecodable file, got %v", err)
	}
}

func TestAllowedWithTranscodingOff(t *testing.T) {
	cases := []struct {
		d    playbackDecision
		want bool
	}{
		{playbackDecision{mode: "direct", videoCopy: true, audioCopy: true}, true},
		{playbackDecision{mode: "remux", videoCopy: true, audioCopy: true}, true},
		{playbackDecision{mode: "remux", videoCopy: true, audioCopy: false}, directStreamConvertsAudioWhenTranscodingOff},
		{playbackDecision{mode: "transcode"}, false},
	}
	for _, c := range cases {
		if got := allowedWithTranscodingOff(c.d); got != c.want {
			t.Errorf("allowedWithTranscodingOff(%+v) = %v, want %v", c.d, got, c.want)
		}
	}
}

func TestStreamingConfigTranscodingAndBudgetPersist(t *testing.T) {
	svc, db, _, _ := setupRemoteQualityTest(t)
	ctx := context.Background()
	admin := store.User{ID: "admin", Role: "admin"}
	cfg := svc.GetStreamingConfig()
	if !cfg.TranscodingEnabled || cfg.RemoteBudgetMbps != 0 {
		t.Fatalf("defaults: transcoding %v budget %d; want on and off", cfg.TranscodingEnabled, cfg.RemoteBudgetMbps)
	}
	cfg.TranscodingEnabled = false
	cfg.RemoteBudgetMbps = 25
	if _, err := svc.UpdateStreamingConfig(ctx, admin, cfg, ""); err != nil {
		t.Fatalf("UpdateStreamingConfig: %v", err)
	}
	cfg.RemoteBudgetMbps = -1
	if _, err := svc.UpdateStreamingConfig(ctx, admin, cfg, ""); !errors.Is(err, ErrInvalidStreamingConfig) {
		t.Fatalf("negative budget should be rejected, got %v", err)
	}

	reloaded, err := NewService(ctx, db, t.TempDir(), nil)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	got := reloaded.GetStreamingConfig()
	if got.TranscodingEnabled || got.RemoteBudgetMbps != 25 {
		t.Fatalf("reloaded: transcoding %v budget %d; want off and 25", got.TranscodingEnabled, got.RemoteBudgetMbps)
	}

	// Configs saved before the setting existed keep transcoding on.
	if err := db.SetSetting(ctx, StreamingConfigSettingKey, `{"max_global_transcodes":2}`); err != nil {
		t.Fatalf("SetSetting: %v", err)
	}
	legacy, err := NewService(ctx, db, t.TempDir(), nil)
	if err != nil {
		t.Fatalf("NewService legacy: %v", err)
	}
	if !legacy.GetStreamingConfig().TranscodingEnabled {
		t.Fatalf("a config saved before transcoding_enabled existed must keep transcoding on")
	}
}

func (s *Service) activeStream(t *testing.T, id string) ActiveStream {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	st, ok := s.active[id]
	if !ok {
		t.Fatalf("session %s not active", id)
	}
	return *st
}
