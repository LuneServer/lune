package stream

import "errors"

// ErrVideoTranscodeOff is returned by Negotiate when the Transcoding setting is off and the file
// cannot play on the client without re-encoding video.
var ErrVideoTranscodeOff = errors.New("video transcoding is turned off on this server")

// VideoTranscodeOffMessage is the viewer-facing message for ErrVideoTranscodeOff.
const VideoTranscodeOffMessage = "This server doesn't convert video, and this file can't play on this device"

// directStreamConvertsAudioWhenTranscodingOff decides whether Direct Stream may still convert
// audio (e.g. DTS or TrueHD to AAC) while the Transcoding setting is off. Audio conversion is
// cheap and keeps many more files playable, so it stays on; set it to false to make "off" mean
// copy-only remux. This is the only place that decides it.
const directStreamConvertsAudioWhenTranscodingOff = true

// withoutVideoTranscodeRequests drops the client requests that can only be met by re-encoding
// video (forced quality, a bitrate limit, bitmap subtitle burn-in), so with transcoding off the
// original plays instead. When qualityRequest is set, MaxHeight came with a quality pick and is
// dropped too. Otherwise it is a device capability and kept, like codecs, containers and HDR: a
// file the device cannot decode fails with ErrVideoTranscodeOff instead of playing broken.
func withoutVideoTranscodeRequests(caps ClientCapabilities, qualityRequest bool) ClientCapabilities {
	caps.ForceTranscode = false
	caps.MaxBitrate = 0
	caps.BurnSubtitleStreamIdx = nil
	if qualityRequest {
		caps.MaxHeight = 0
	}
	return caps
}

// allowedWithTranscodingOff reports whether a playback decision can run with the Transcoding
// setting off: Direct Play, or Direct Stream that copies video.
func allowedWithTranscodingOff(d playbackDecision) bool {
	switch d.mode {
	case "direct":
		return true
	case "remux":
		return d.videoCopy && (d.audioCopy || directStreamConvertsAudioWhenTranscodingOff)
	default:
		return false
	}
}

// VideoTranscodeAllowed reports whether the server may re-encode video right now (FFmpeg
// available and the Transcoding setting on).
func (s *Service) VideoTranscodeAllowed() bool {
	return s != nil && s.transcoder.VideoTranscodeAllowed()
}
