package stream

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

func TestBuildRemuxSegmentPlanAndPlaylist(t *testing.T) {
	idx := KeyframeIndex{
		KeyframesSec: []float64{0.000, 0.501, 1.210, 6.507, 14.014, 15.015, 20.020},
		StartSec:     0.000,
	}
	plan, ok := buildRemuxSegmentPlan(idx, 25_025, 0, 3.0)
	if !ok {
		t.Fatalf("expected valid remux segment plan")
	}
	if len(plan.Segments) != 4 {
		t.Fatalf("expected 4 segments, got %d: %+v", len(plan.Segments), plan.Segments)
	}
	wantStarts := []float64{0.000, 6.507, 14.014, 20.020}
	wantDurs := []float64{6.507, 7.507, 6.006, 5.005}
	for i := range wantStarts {
		if math.Abs(plan.Segments[i].StartSec-wantStarts[i]) > 0.001 {
			t.Fatalf("seg %d start = %.3f, want %.3f", i, plan.Segments[i].StartSec, wantStarts[i])
		}
		if math.Abs(plan.Segments[i].Duration-wantDurs[i]) > 0.001 {
			t.Fatalf("seg %d dur = %.3f, want %.3f", i, plan.Segments[i].Duration, wantDurs[i])
		}
	}
	if plan.TargetDuration != 8 {
		t.Fatalf("TargetDuration = %d, want 8", plan.TargetDuration)
	}

	pl := buildRemuxVODPlaylist(plan)
	for _, want := range []string{
		"#EXTM3U",
		"#EXT-X-VERSION:7",
		"#EXT-X-TARGETDURATION:8",
		"#EXT-X-PLAYLIST-TYPE:VOD",
		"#EXT-X-INDEPENDENT-SEGMENTS",
		`#EXT-X-MAP:URI="init.mp4"`,
		"#EXTINF:6.507000,\nseg_00000.m4s",
		"#EXTINF:7.507000,\nseg_00001.m4s",
		"#EXTINF:6.006000,\nseg_00002.m4s",
		"#EXTINF:5.005000,\nseg_00003.m4s",
		"#EXT-X-ENDLIST",
	} {
		if !strings.Contains(pl, want) {
			t.Fatalf("expected remux VOD playlist to contain %q, got:\n%s", want, pl)
		}
	}

	// Resume snapping: requesting 14.500s should snap to keyframe 14.014s.
	resumed, ok := buildRemuxSegmentPlan(idx, 25_025, 14_500, 3.0)
	if !ok {
		t.Fatalf("expected valid resumed remux plan")
	}
	if resumed.SessionStartOffsetMS() != 14_014 {
		t.Fatalf("SessionStartOffsetMS = %d, want 14014", resumed.SessionStartOffsetMS())
	}
	if len(resumed.Segments) != 2 {
		t.Fatalf("expected 2 resumed segments, got %d", len(resumed.Segments))
	}
	if math.Abs(resumed.SeekTargetSec(0)-14.009) > 0.001 {
		t.Fatalf("SeekTargetSec(0) = %.6f, want 14.009", resumed.SeekTargetSec(0))
	}
}

func TestBuildRemuxSegmentPlanOffsetAndRejections(t *testing.T) {
	// Non-zero FileStartSec (e.g. remuxed broadcast TS starting at 5.0s).
	idx := KeyframeIndex{
		KeyframesSec: []float64{5.0, 13.0, 15.0, 16.0, 20.0, 27.0, 28.0},
		StartSec:     5.0,
	}
	plan, ok := buildRemuxSegmentPlan(idx, 30_000, 10_500, 3.0)
	if !ok {
		t.Fatalf("expected valid offset plan")
	}
	// 5.0 + 10.5 = 15.5 -> snaps to keyframe 15.0 (offset 10.0s = 10_000ms).
	if plan.SessionStartOffsetMS() != 10_000 {
		t.Fatalf("SessionStartOffsetMS = %d, want 10000", plan.SessionStartOffsetMS())
	}
	if math.Abs(plan.SeekTargetSec(0)-9.995) > 0.001 {
		t.Fatalf("SeekTargetSec(0) = %.6f, want 9.995", plan.SeekTargetSec(0))
	}

	// Reject truncated Cues stopping halfway through a 1-hour movie.
	if _, ok := buildRemuxSegmentPlan(KeyframeIndex{
		KeyframesSec: []float64{0, 5, 10, 15},
		StartSec:     0,
	}, 3_600_000, 0, 3.0); ok {
		t.Fatalf("expected truncated keyframe index to be rejected")
	}

	// Reject single-keyframe long file.
	if _, ok := buildRemuxSegmentPlan(KeyframeIndex{
		KeyframesSec: []float64{0},
		StartSec:     0,
	}, 60_000, 0, 3.0); ok {
		t.Fatalf("expected single-keyframe 60s file to be rejected")
	}

	// Reject >120s gap.
	if _, ok := buildRemuxSegmentPlan(KeyframeIndex{
		KeyframesSec: []float64{0, 150},
		StartSec:     0,
	}, 160_000, 0, 3.0); ok {
		t.Fatalf("expected >120s segment gap to be rejected")
	}

	// Tiny trailing tail (< 50ms) merges into previous segment.
	merged, ok := buildRemuxSegmentPlan(KeyframeIndex{
		KeyframesSec: []float64{0, 4.0, 8.0},
		StartSec:     0,
	}, 8_020, 0, 3.0)
	if !ok {
		t.Fatalf("expected valid plan with tiny tail")
	}
	if len(merged.Segments) != 2 {
		t.Fatalf("expected tiny tail to merge into 2 segments, got %d", len(merged.Segments))
	}
	if math.Abs(merged.Segments[1].Duration-4.020) > 0.001 {
		t.Fatalf("merged last segment dur = %.3f, want 4.020", merged.Segments[1].Duration)
	}
}

func TestUsesVODPlaylistAndArgsForRemuxVOD(t *testing.T) {
	plan, ok := buildRemuxSegmentPlan(KeyframeIndex{
		KeyframesSec: []float64{0, 6, 12, 18},
		StartSec:     0,
	}, 24_000, 0, 3.0)
	if !ok {
		t.Fatalf("expected plan")
	}

	if usesVODPlaylist(TranscodeOptions{Mode: "remux", DurationMS: 24_000}) {
		t.Fatalf("remux without RemuxPlan should stay EVENT")
	}
	if !usesVODPlaylist(TranscodeOptions{Mode: "remux", DurationMS: 24_000, RemuxPlan: plan}) {
		t.Fatalf("remux with RemuxPlan should use VOD playlist")
	}

	tr := &Transcoder{ffmpegBin: "/usr/bin/ffmpeg", hwAccel: HWAccelNone}
	args := strings.Join(tr.buildFFmpegArgs("/media/4k.mkv", "/tmp/out", TranscodeOptions{
		Mode:          "remux",
		VideoCodec:    "hevc",
		AudioCopy:     false,
		AudioCodec:    "eac3",
		AudioChannels: 6,
		DurationMS:    24_000,
		StartSegment:  2,
		RemuxPlan:     plan,
	}), " ")
	for _, want := range []string{
		"-noaccurate_seek -ss 11.995000",
		"-copyts",
		"-drc_scale 0",
		"-c:v copy -tag:v hvc1",
		"-c:a aac",
		"-output_ts_offset 1.000",
		"-f mp4",
		"+frag_keyframe+empty_moov+default_base_moof+negative_cts_offsets+delay_moov+frag_discont+skip_trailer",
		"pipe:1",
	} {
		if !strings.Contains(args, want) {
			t.Fatalf("expected remux VOD ffmpeg args to contain %q, got: %s", want, args)
		}
	}
	if strings.Contains(args, "-f hls") {
		t.Fatalf("remux VOD args should pipe fMP4 rather than invoking -f hls: %s", args)
	}
}

func TestKeyframeCacheInvalidation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sample.bin")
	if err := os.WriteFile(path, []byte("v1"), 0o640); err != nil {
		t.Fatal(err)
	}

	cache := newKeyframeCache()
	calls := 0
	loader := func(_ context.Context, _ string) (KeyframeIndex, bool) {
		calls++
		return KeyframeIndex{KeyframesSec: []float64{0, float64(calls * 5)}}, true
	}

	idx1, ok := cache.getOrLoad(context.Background(), path, loader)
	if !ok || calls != 1 || idx1.KeyframesSec[1] != 5 {
		t.Fatalf("first load unexpected: ok=%v calls=%d idx=%+v", ok, calls, idx1)
	}
	// Second call hits cache.
	idx2, ok := cache.getOrLoad(context.Background(), path, loader)
	if !ok || calls != 1 || idx2.KeyframesSec[1] != 5 {
		t.Fatalf("expected cache hit: ok=%v calls=%d idx=%+v", ok, calls, idx2)
	}
	// Changing file size invalidates cache.
	if err := os.WriteFile(path, []byte("v2-longer"), 0o640); err != nil {
		t.Fatal(err)
	}
	idx3, ok := cache.getOrLoad(context.Background(), path, loader)
	if !ok || calls != 2 || idx3.KeyframesSec[1] != 10 {
		t.Fatalf("expected cache invalidation: ok=%v calls=%d idx=%+v", ok, calls, idx3)
	}
}

// --- Real FFmpeg integration helpers ---

func requireFFmpegTools(t *testing.T) (string, string) {
	t.Helper()
	ffmpegBin, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg not installed")
	}
	ffprobeBin, err := exec.LookPath("ffprobe")
	if err != nil {
		t.Skip("ffprobe not installed")
	}
	return ffmpegBin, ffprobeBin
}

func runFFmpegCmd(t *testing.T, bin string, args ...string) {
	t.Helper()
	cmd := exec.Command(bin, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("ffmpeg %v failed: %v\n%s", args, err, string(out))
	}
}

func probeDurationMSAndFrames(t *testing.T, ffprobeBin, path string) (int64, int) {
	t.Helper()
	out, err := exec.Command(ffprobeBin,
		"-hide_banner", "-loglevel", "error",
		"-select_streams", "v:0",
		"-count_frames",
		"-show_entries", "format=duration:stream=nb_read_frames",
		"-of", "json",
		path,
	).Output()
	if err != nil {
		t.Fatalf("ffprobe %s failed: %v", path, err)
	}
	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			NBReadFrames string `json:"nb_read_frames"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out, &parsed); err != nil {
		t.Fatalf("unmarshal ffprobe output: %v (%s)", err, string(out))
	}
	durSec, _ := strconv.ParseFloat(parsed.Format.Duration, 64)
	frames := 0
	if len(parsed.Streams) > 0 {
		frames, _ = strconv.Atoi(parsed.Streams[0].NBReadFrames)
	}
	return int64(math.Round(durSec * 1000.0)), frames
}

func verifyHLSPlaylistDecodesCleanly(t *testing.T, ffmpegBin, ffprobeBin, playlistPath string, wantFrames int) {
	t.Helper()
	cmd := exec.Command(ffmpegBin,
		"-hide_banner", "-v", "error",
		"-i", playlistPath,
		"-fps_mode", "passthrough",
		"-enc_time_base", "demux",
		"-f", "null", "-",
	)
	out, err := cmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "" {
		t.Fatalf("ffmpeg decode of %s reported errors: err=%v stderr=%q", playlistPath, err, string(out))
	}
	_, gotFrames := probeDurationMSAndFrames(t, ffprobeBin, playlistPath)
	if wantFrames > 0 && gotFrames != wantFrames {
		t.Fatalf("decoded frame count for %s = %d, want %d", playlistPath, gotFrames, wantFrames)
	}
}

func TestKeyframeParsersMatchRealFFmpegOutputs(t *testing.T) {
	ffmpegBin, ffprobeBin := requireFFmpegTools(t)
	dir := t.TempDir()

	// 1. Uneven GOP H.264 MKV with B-frames (0, 8, 10, 11, 15, 22, 23s).
	mkvPath := filepath.Join(dir, "uneven.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=26:size=160x90:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=26:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "999", "-sc_threshold", "0", "-bf", "2",
		"-force_key_frames", "0,8,10,11,15,22,23",
		"-c:a", "aac", "-b:a", "96k",
		mkvPath,
	)

	// 2. Uneven GOP H.264 23.976fps MP4 with B-frames + edit list + AAC priming.
	mp4Path := filepath.Join(dir, "elst.mp4")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=22:size=160x90:rate=24000/1001",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=22:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "1", "-sc_threshold", "0", "-bf", "3",
		"-force_key_frames", "0,0.5,1.2,6.5,14.0,15.0,19.0",
		"-c:a", "aac", "-b:a", "96k",
		mp4Path,
	)

	// 3. Non-zero start offset MKV (5.0s).
	offsetMKV := filepath.Join(dir, "offset5.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", mkvPath, "-c", "copy", "-output_ts_offset", "5.0",
		offsetMKV,
	)

	// 4. MPEG-TS (exercises ffprobe fallback).
	tsPath := filepath.Join(dir, "sample.ts")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", mkvPath, "-c", "copy",
		tsPath,
	)

	for _, tc := range []struct {
		name      string
		path      string
		fastParse func(io.ReadSeeker) (KeyframeIndex, bool)
	}{
		{"mkv", mkvPath, parseMKVKeyframes},
		{"mp4", mp4Path, parseMP4Keyframes},
		{"offset_mkv", offsetMKV, parseMKVKeyframes},
		{"mpegts_fallback", tsPath, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			refIdx, ok := probeKeyframesFFprobe(context.Background(), ffprobeBin, tc.path)
			if !ok || len(refIdx.KeyframesSec) < 5 {
				t.Fatalf("ffprobe reference failed: ok=%v kfs=%v", ok, refIdx.KeyframesSec)
			}
			var got KeyframeIndex
			if tc.fastParse != nil {
				f, err := os.Open(tc.path)
				if err != nil {
					t.Fatal(err)
				}
				defer f.Close()
				got, ok = tc.fastParse(f)
				if !ok {
					t.Fatalf("fast parser failed for %s", tc.name)
				}
			} else {
				got, ok = extractKeyframes(context.Background(), ffprobeBin, tc.path)
				if !ok {
					t.Fatalf("extractKeyframes fallback failed for %s", tc.name)
				}
			}
			if len(got.KeyframesSec) != len(refIdx.KeyframesSec) {
				t.Fatalf("keyframe count mismatch: got %d (%v), ref %d (%v)", len(got.KeyframesSec), got.KeyframesSec, len(refIdx.KeyframesSec), refIdx.KeyframesSec)
			}
			for i := range refIdx.KeyframesSec {
				if math.Abs(got.KeyframesSec[i]-refIdx.KeyframesSec[i]) > 0.005 {
					t.Fatalf("keyframe[%d] = %.6f, ref %.6f", i, got.KeyframesSec[i], refIdx.KeyframesSec[i])
				}
			}
		})
	}
}

func TestRemuxVODEndToEndFormatsAndAudioModes(t *testing.T) {
	ffmpegBin, ffprobeBin := requireFFmpegTools(t)
	dir := t.TempDir()

	mkvH264 := filepath.Join(dir, "uneven_h264.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=25:size=160x90:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=25:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "1", "-sc_threshold", "0", "-bf", "2",
		"-force_key_frames", "0,0.5,1.5,8,10,11,15,21",
		"-c:a", "aac", "-b:a", "96k",
		mkvH264,
	)

	mp4Elst := filepath.Join(dir, "elst_bframes.mp4")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=22:size=160x90:rate=24000/1001",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=22:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "1", "-sc_threshold", "0", "-bf", "3",
		"-force_key_frames", "0,0.5,1.2,6.5,14.0,15.0,19.0",
		"-c:a", "aac", "-b:a", "96k",
		mp4Elst,
	)

	offsetMKV := filepath.Join(dir, "offset5.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-i", mkvH264, "-c", "copy", "-output_ts_offset", "5.0",
		offsetMKV,
	)

	tr := NewTranscoder(filepath.Join(dir, "data"), nil)
	defer tr.Close()

	cases := []struct {
		name       string
		path       string
		videoCodec string
		audioCopy  bool
		audioCodec string
	}{
		{"mkv_audio_copy", mkvH264, "h264", true, "aac"},
		{"mkv_audio_transcode", mkvH264, "h264", false, "aac"},
		{"mp4_elst_audio_copy", mp4Elst, "h264", true, "aac"},
		{"offset5_mkv_audio_copy", offsetMKV, "h264", true, "aac"},
	}

	// Include 10-bit 23.976fps HEVC + E-AC-3 5.1 MKV (typical 4K HDR remux) when libx265 is present.
	if encOut, err := exec.Command(ffmpegBin, "-hide_banner", "-encoders").Output(); err == nil && strings.Contains(string(encOut), "libx265") {
		hevcMKV := filepath.Join(dir, "hevc_10bit_23976.mkv")
		runFFmpegCmd(t, ffmpegBin,
			"-hide_banner", "-loglevel", "error", "-y",
			"-f", "lavfi", "-i", "testsrc=duration=25:size=160x90:rate=24000/1001",
			"-f", "lavfi", "-i", "sine=frequency=440:duration=25:sample_rate=48000",
			"-c:v", "libx265", "-pix_fmt", "yuv420p10le",
			"-x265-params", "log-level=error:keyint=999:min-keyint=1:scenecut=0:bframes=4",
			"-force_key_frames", "0,0.5,1.2,6.5,14.0,15.0,20.0",
			"-c:a", "eac3", "-ac", "6", "-b:a", "384k",
			hevcMKV,
		)
		cases = append(cases,
			struct {
				name       string
				path       string
				videoCodec string
				audioCopy  bool
				audioCodec string
			}{"hevc10_eac3_copy", hevcMKV, "hevc", true, "eac3"},
			struct {
				name       string
				path       string
				videoCodec string
				audioCopy  bool
				audioCodec string
			}{"hevc10_eac3_to_aac", hevcMKV, "hevc", false, "eac3"},
		)
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			durMS, wantFrames := probeDurationMSAndFrames(t, ffprobeBin, tc.path)
			kfIdx, ok := tr.ResolveKeyframes(context.Background(), tc.path)
			if !ok {
				t.Fatalf("ResolveKeyframes failed for %s", tc.name)
			}
			plan, ok := buildRemuxSegmentPlan(kfIdx, durMS, 0, float64(hlsSegmentSeconds))
			if !ok {
				t.Fatalf("buildRemuxSegmentPlan failed for %s", tc.name)
			}

			opts := TranscodeOptions{
				Mode:          "remux",
				VideoCodec:    tc.videoCodec,
				AudioCopy:     tc.audioCopy,
				AudioCodec:    tc.audioCodec,
				AudioChannels: 6,
				DurationMS:    durMS,
				RemuxPlan:     plan,
			}
			sessID := "test-" + tc.name
			defer tr.Stop(sessID)

			m3u8Path, err := tr.EnsureSession(context.Background(), sessID, "u1", tc.path, opts, "index.m3u8")
			if err != nil {
				t.Fatalf("EnsureSession index.m3u8: %v", err)
			}
			rawPL, err := os.ReadFile(m3u8Path)
			if err != nil {
				t.Fatal(err)
			}
			pl := string(rawPL)
			if !strings.Contains(pl, "#EXT-X-PLAYLIST-TYPE:VOD") || !strings.Contains(pl, "#EXT-X-ENDLIST") {
				t.Fatalf("expected VOD playlist with ENDLIST, got:\n%s", pl)
			}

			// Fetch init.mp4 and every planned segment via EnsureSession.
			if _, err := tr.EnsureSession(context.Background(), sessID, "u1", tc.path, opts, "init.mp4"); err != nil {
				t.Fatalf("EnsureSession init.mp4: %v", err)
			}
			for _, seg := range plan.Segments {
				segName := fmt.Sprintf("seg_%05d.m4s", seg.Index)
				if _, err := tr.EnsureSession(context.Background(), sessID, "u1", tc.path, opts, segName); err != nil {
					t.Fatalf("EnsureSession %s: %v", segName, err)
				}
			}

			verifyHLSPlaylistDecodesCleanly(t, ffmpegBin, ffprobeBin, m3u8Path, wantFrames)
		})
	}
}

func TestRemuxVODSeekRestartSplicesCleanly(t *testing.T) {
	ffmpegBin, ffprobeBin := requireFFmpegTools(t)
	dir := t.TempDir()

	// Build a 48s MKV with 13 uneven keyframes so jumping to the tail exceeds hlsSeekRestartAheadSegs (8).
	mkvPath := filepath.Join(dir, "long_uneven.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=48:size=160x90:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=48:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "1", "-sc_threshold", "0", "-bf", "2",
		"-force_key_frames", "0,4,8,12,15,16,20,25,29,33,37,41,44",
		"-c:a", "aac", "-b:a", "96k",
		mkvPath,
	)

	durMS, wantFrames := probeDurationMSAndFrames(t, ffprobeBin, mkvPath)
	tr := NewTranscoder(filepath.Join(dir, "data"), nil)
	defer tr.Close()

	kfIdx, ok := tr.ResolveKeyframes(context.Background(), mkvPath)
	if !ok {
		t.Fatalf("ResolveKeyframes failed")
	}
	plan, ok := buildRemuxSegmentPlan(kfIdx, durMS, 0, float64(hlsSegmentSeconds))
	if !ok || len(plan.Segments) < 11 {
		t.Fatalf("expected >= 11 segments, got ok=%v count=%d", ok, len(plan.Segments))
	}

	opts := TranscodeOptions{
		Mode:       "remux",
		VideoCodec: "h264",
		AudioCopy:  true,
		AudioCodec: "aac",
		DurationMS: durMS,
		RemuxPlan:  plan,
	}
	sessID := "seek-splice-test"
	defer tr.Stop(sessID)

	m3u8Path, err := tr.EnsureSession(context.Background(), sessID, "u1", mkvPath, opts, "index.m3u8")
	if err != nil {
		t.Fatalf("EnsureSession index.m3u8: %v", err)
	}

	// Simulate an out-of-window forward seek by removing any mid/tail segments if FFmpeg
	// already ran ahead on a fast CPU, stopping the active worker, and requesting the last
	// segment first (forcing a seek restart at tailSeg), then requesting an earlier segment
	// (forcing a backward seek restart) to verify spliced segments from separate FFmpeg runs.
	tr.mu.Lock()
	sess := tr.sessions[sessID]
	cancel0 := sess.cancel
	done0 := sess.done
	sessDir := sess.dir
	tr.mu.Unlock()
	cancel0()
	<-done0

	// Keep init.mp4, index.m3u8, and seg_00000.m4s from Run 0; wipe seg_00001+ so later
	// requests MUST be produced by restarted FFmpeg processes.
	for i := 1; i < len(plan.Segments); i++ {
		_ = os.Remove(filepath.Join(sessDir, fmt.Sprintf("seg_%05d.m4s", i)))
	}

	// Out-of-bounds segment index must fail with ErrInvalidSegment.
	oobName := fmt.Sprintf("seg_%05d.m4s", len(plan.Segments))
	if _, err := tr.EnsureSession(context.Background(), sessID, "u1", mkvPath, opts, oobName); err != ErrInvalidSegment {
		t.Fatalf("expected ErrInvalidSegment for %s, got %v", oobName, err)
	}

	// Forward seek restart to seg 9 (produces seg 9..end).
	tailStart := len(plan.Segments) - 2
	if _, err := tr.EnsureSession(context.Background(), sessID, "u1", mkvPath, opts, fmt.Sprintf("seg_%05d.m4s", tailStart)); err != nil {
		t.Fatalf("forward seek restart failed: %v", err)
	}
	if _, err := tr.EnsureSession(context.Background(), sessID, "u1", mkvPath, opts, fmt.Sprintf("seg_%05d.m4s", len(plan.Segments)-1)); err != nil {
		t.Fatalf("tail segment after forward seek failed: %v", err)
	}

	// Backward seek restart to seg 1 (fills seg 1..tailStart-1).
	for i := 1; i < tailStart; i++ {
		if _, err := tr.EnsureSession(context.Background(), sessID, "u1", mkvPath, opts, fmt.Sprintf("seg_%05d.m4s", i)); err != nil {
			t.Fatalf("segment %d after backward seek failed: %v", i, err)
		}
	}

	// Now seg_00000 came from Run 0, seg_00001..tailStart-1 came from Run 2, and seg_tailStart..end
	// came from Run 1 (or Run 2). Decode the full playlist and confirm exact frame count!
	verifyHLSPlaylistDecodesCleanly(t, ffmpegBin, ffprobeBin, m3u8Path, wantFrames)
}

func TestRemuxVODServiceNegotiateAndResume(t *testing.T) {
	ffmpegBin, ffprobeBin := requireFFmpegTools(t)
	dir := t.TempDir()

	mkvPath := filepath.Join(dir, "movie.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=24:size=160x90:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=24:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999", "-keyint_min", "1", "-sc_threshold", "0", "-bf", "2",
		"-force_key_frames", "0,6,12,18",
		"-c:a", "aac", "-b:a", "96k",
		mkvPath,
	)
	durMS, _ := probeDurationMSAndFrames(t, ffprobeBin, mkvPath)

	ctx := context.Background()
	st, err := store.Open(ctx, filepath.Join(dir, "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	user := store.User{
		ID:           "user-remux",
		Username:     "viewer",
		DisplayName:  "Viewer",
		PasswordHash: "hash",
		Role:         "admin",
		AllLibraries: true,
	}
	if err := st.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	lib := store.Library{
		ID:       "lib-remux",
		Name:     "Movies",
		Kind:     "movies",
		RootPath: dir,
	}
	if err := st.CreateLibrary(ctx, lib); err != nil {
		t.Fatal(err)
	}
	streamsJSON, _ := json.Marshal([]metadata.StreamInfo{
		{Index: 0, Type: "video", Codec: "h264", Width: 160, Height: 90, PixFmt: "yuv420p"},
		{Index: 1, Type: "audio", Codec: "aac", Channels: 2, Default: true},
	})
	item := store.MediaItem{
		ID:            "item-remux",
		LibraryID:     lib.ID,
		Kind:          "movie",
		Title:         "Test Remux VOD",
		SortTitle:     "test remux vod",
		FilePath:      mkvPath,
		Container:     "mkv",
		VideoCodec:    "h264",
		VideoWidth:    160,
		VideoHeight:   90,
		AudioCodec:    "aac",
		AudioChannels: 2,
		DurationMS:    durMS,
		StreamsJSON:   string(streamsJSON),
	}
	if err := st.UpsertMediaItem(ctx, item); err != nil {
		t.Fatal(err)
	}

	svc, err := NewService(ctx, st, filepath.Join(dir, "data"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Shutdown()

	// Client supports mp4/h264/aac (not mkv) -> negotiates remux (like Apple Native Player).
	resumeReq := int64(13_200)
	plan, err := svc.Negotiate(ctx, user, item.ID, ClientCapabilities{
		Containers:      []string{"mp4"},
		VideoCodecs:     []string{"h264"},
		AudioCodecs:     []string{"aac"},
		StartPositionMS: &resumeReq,
		ClientName:      "AppleTV-Native",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("Negotiate: %v", err)
	}
	if plan.Mode != "remux" {
		t.Fatalf("expected remux mode, got %q", plan.Mode)
	}
	// 13.2s snaps to keyframe at 12.0s.
	if plan.ResumePositionMS != 12_000 {
		t.Fatalf("ResumePositionMS = %d, want 12000", plan.ResumePositionMS)
	}

	// Serve index.m3u8 via ServeHLS over httptest and verify it is a complete VOD playlist.
	prefix := "/stream/hls/"
	if !strings.HasPrefix(plan.StreamURL, prefix) {
		t.Fatalf("unexpected StreamURL: %s", plan.StreamURL)
	}
	rest := strings.TrimPrefix(plan.StreamURL, prefix)
	slash := strings.IndexByte(rest, '/')
	token := rest[:slash]
	fileName := rest[slash+1:]

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, prefix)
		i := strings.IndexByte(p, '/')
		if i < 0 {
			http.NotFound(w, r)
			return
		}
		svc.ServeHLS(w, r, p[:i], p[i+1:])
	}))
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/stream/hls/" + token + "/" + fileName)
	if err != nil {
		t.Fatalf("GET playlist: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET playlist status = %d: %s", resp.StatusCode, string(body))
	}
	pl := string(body)
	if !strings.Contains(pl, "#EXT-X-PLAYLIST-TYPE:VOD") || !strings.Contains(pl, "#EXT-X-ENDLIST") {
		t.Fatalf("expected VOD playlist from ServeHLS, got:\n%s", pl)
	}
	if !strings.Contains(pl, "seg_00000.m4s") || !strings.Contains(pl, "seg_00001.m4s") {
		t.Fatalf("expected 2 remaining segments (12-18s, 18-24s), got:\n%s", pl)
	}

	// Decode the HTTP-served resumed VOD stream with FFmpeg (should have ~288 frames = 12s * 24fps).
	verifyHLSPlaylistDecodesCleanly(t, ffmpegBin, ffprobeBin, srv.URL+plan.StreamURL, 288)
}

func TestRemuxVODSingleKeyframeShortClip(t *testing.T) {
	ffmpegBin, ffprobeBin := requireFFmpegTools(t)
	dir := t.TempDir()

	mkvPath := filepath.Join(dir, "short.mkv")
	runFFmpegCmd(t, ffmpegBin,
		"-hide_banner", "-loglevel", "error", "-y",
		"-f", "lavfi", "-i", "testsrc=duration=2:size=160x90:rate=24",
		"-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000",
		"-c:v", "libx264", "-preset", "ultrafast", "-g", "999",
		"-c:a", "aac", "-b:a", "96k",
		mkvPath,
	)
	durMS, wantFrames := probeDurationMSAndFrames(t, ffprobeBin, mkvPath)

	tr := NewTranscoder(filepath.Join(dir, "data"), nil)
	defer tr.Close()

	kfIdx, ok := tr.ResolveKeyframes(context.Background(), mkvPath)
	if !ok {
		t.Fatalf("ResolveKeyframes failed on short clip")
	}
	plan, ok := buildRemuxSegmentPlan(kfIdx, durMS, 0, float64(hlsSegmentSeconds))
	if !ok || len(plan.Segments) != 1 {
		t.Fatalf("expected 1 segment for 2s clip, got ok=%v segs=%v", ok, plan)
	}

	opts := TranscodeOptions{
		Mode:       "remux",
		VideoCodec: "h264",
		AudioCopy:  true,
		AudioCodec: "aac",
		DurationMS: durMS,
		RemuxPlan:  plan,
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	m3u8Path, err := tr.EnsureSession(ctx, "short-clip", "u1", mkvPath, opts, "index.m3u8")
	if err != nil {
		t.Fatalf("EnsureSession short clip: %v", err)
	}
	verifyHLSPlaylistDecodesCleanly(t, ffmpegBin, ffprobeBin, m3u8Path, wantFrames)
}
