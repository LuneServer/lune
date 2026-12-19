package stream

// QualityRung is one step of the playback quality ladder.
type QualityRung struct {
	ID      string
	Label   string
	Width   int // 16:9 width of the rung, for matching scope and other wide sources
	Height  int
	Bitrate int64 // video bitrate cap in bits/s
}

// QualityLadder is the single quality ladder, highest first. The web player's menu and Auto
// picks (web/src/lib/autoQuality.ts, checked by TestQualityLadderMatchesWebClient), the Console's
// per-user remote cap choices, and the server's bitrate-to-height mapping all use it. "Original"
// sits above it and is not a rung. The bitrates are tuned for H.264; HEVC and AV1 transcodes use
// the same rungs and simply look better at them.
var QualityLadder = []QualityRung{
	{ID: "4k-40", Label: "4K · 40 Mbps", Width: 3840, Height: 2160, Bitrate: 40_000_000},
	{ID: "1080p-20", Label: "1080p · 20 Mbps", Width: 1920, Height: 1080, Bitrate: 20_000_000},
	{ID: "1080p-10", Label: "1080p · 10 Mbps", Width: 1920, Height: 1080, Bitrate: 10_000_000},
	{ID: "720p", Label: "720p · 4 Mbps", Width: 1280, Height: 720, Bitrate: 4_000_000},
	{ID: "480p", Label: "480p · 1.5 Mbps", Width: 854, Height: 480, Bitrate: 1_500_000},
	{ID: "360p", Label: "360p · 0.7 Mbps", Width: 640, Height: 360, Bitrate: 700_000},
}

// RemoteBitrateFloor is the lowest rung's bitrate: the least a remote session is ever limited to
// by the upload budget. When the budget is used up, new remote sessions still play at this floor
// rather than being refused, so the budget can be oversubscribed by a few low-quality streams.
var RemoteBitrateFloor = QualityLadder[len(QualityLadder)-1].Bitrate

// rungForBitrate returns the highest rung whose bitrate fits under bps, or the lowest rung when
// none does.
func rungForBitrate(bps int64) QualityRung {
	for _, r := range QualityLadder {
		if r.Bitrate <= bps {
			return r
		}
	}
	return QualityLadder[len(QualityLadder)-1]
}

// heightForBitrate maps a bitrate limit to the height of the highest rung that fits under it,
// so a transcode forced by a server limit gets a sensible resolution (8 Mbps plays as 720p at
// 8 Mbps, not as a starved 4K picture). It returns 0 (no height limit) for no limit.
func heightForBitrate(bps int64) int {
	if bps <= 0 {
		return 0
	}
	return rungForBitrate(bps).Height
}

// SnapBitrateToLadder maps a stored bitrate preference (from an older client or ladder) to the
// highest rung that fits under it; 0 stays 0 (no limit).
func SnapBitrateToLadder(bps int64) int64 {
	if bps <= 0 {
		return 0
	}
	return rungForBitrate(bps).Bitrate
}
