package library

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// NormalizeArtworkWidth maps an optional requested thumbnail width (?w=) onto a small
// fixed set of safe buckets (160, 360, 720, 1280, 1920, 2560) so arbitrary query
// parameters cannot cause unbounded thumbnail cache growth. Zero means serve the original
// image untouched.
func NormalizeArtworkWidth(requested int) int {
	switch {
	case requested <= 0:
		return 0
	case requested <= 200:
		return 160
	case requested <= 480:
		return 360
	case requested <= 800:
		return 720
	case requested <= 1440:
		return 1280
	case requested <= 2048:
		return 1920
	case requested <= 2880:
		return 2560
	default:
		return 0
	}
}

// ArtworkThumbsDirName is the subdirectory of the artwork dir holding generated thumbnails.
// Maintenance prunes it by age instead of treating its files as orphaned artwork.
const ArtworkThumbsDirName = "thumbs"

// maxThumbSourcePixels caps the decoded size of a thumbnail source (~40 MP, ~160 MB as RGBA).
// Larger images are served untouched rather than decoded into memory. A var so tests can lower it.
var maxThumbSourcePixels int64 = 40_000_000

// thumbTouchInterval is how stale a cached thumbnail's mtime may get before a cache hit
// refreshes it, so maintenance can prune thumbnails nobody has requested in a while.
const thumbTouchInterval = 24 * time.Hour

// passthroughSuffix marks "serve the original for this source and bucket": the source is
// already small enough, too large to decode, transparent, or in a format we can't decode.
const passthroughSuffix = ".orig"

// maxConcurrentThumbs caps concurrent thumbnail generation regardless of core count.
const maxConcurrentThumbs = 3

// origUpgradeNegTTL suppresses repeated upstream TMDB original fetches after a failure or 404.
// A var so tests can shorten it.
var origUpgradeNegTTL = 10 * time.Minute

var (
	thumbInFlight       sync.Map // thumbPath -> *thumbCall
	decodeInFlight      sync.Map // source key -> *decodeCall
	origUpgradeInFlight sync.Map // origPath -> struct{}
	origUpgradeFail     sync.Map // origPath -> time.Time (negative cache expiry)
	// origUpgradeSem bounds concurrent background TMDB original fetches independently of
	// thumbSem and TMDBClient.personArtSem.
	origUpgradeSem = make(chan struct{}, maxConcurrentThumbs)
	// thumbSem bounds concurrent thumbnail decodes/encodes across all requests. A decode near the
	// pixel cap can hold ~280 MB (RGBA plus the RGB working buffer), so stay at 3 even on big
	// machines to keep peak memory sane on low-RAM NAS boxes.
	thumbSem = make(chan struct{}, min(max(1, runtime.NumCPU()), maxConcurrentThumbs))
)

type thumbCall struct {
	done chan struct{}
	path string
	err  error
}

type decodeCall struct {
	done chan struct{}
	img  image.Image
	err  error
}

// ResolveArtworkSized resolves artPath and, when requestedWidth maps to a supported
// thumbnail bucket smaller than the source image, generates and caches a resized JPEG
// under <artworkDir>/thumbs/. Unsupported formats, transparent images, oversized sources
// and decode errors fall back to the original file so artwork always renders.
//
// fallback is true when a temporary lower-resolution source was served (for example while
// a TMDB original backdrop upgrade is downloading in the background, or on a transient
// resize error), signaling HTTP handlers to avoid long-lived browser caching.
func (s *Service) ResolveArtworkSized(ctx context.Context, artPath string, requestedWidth int) (path string, fallback bool, err error) {
	bucket := NormalizeArtworkWidth(requestedWidth)
	// If artPath is a sharded TMDB w1280 backdrop and the full-resolution original is already
	// cached on disk (e.g. eagerly downloaded during scan or backfill), serve bucket > 1280
	// directly from the original without first fetching w1280. For smaller resized buckets
	// (<= 1280), prefer w1280 when already on disk (cheaper to decode) and otherwise downsample
	// locally from the cached original so no extra upstream w1280 request is needed.
	if origPath, isTMDBBackdrop := s.tmdbOriginalPathFor(artPath); isTMDBBackdrop {
		if info, statErr := os.Stat(origPath); statErr == nil && !info.IsDir() && info.Size() > 0 {
			origUpgradeFail.Delete(origPath)
			if bucket > 1280 {
				return s.resolveThumbFromFile(ctx, origPath, bucket)
			}
			if bucket > 0 {
				if wInfo, wErr := os.Stat(artPath); wErr == nil && !wInfo.IsDir() && wInfo.Size() > 0 {
					return s.resolveThumbFromFile(ctx, artPath, bucket)
				}
				return s.resolveThumbFromFile(ctx, origPath, bucket)
			}
		}
	}

	resolved, err := s.ResolveArtwork(ctx, artPath)
	if err != nil {
		// If w1280 cannot be fetched (e.g. offline or TMDB unconfigured) but the original is
		// already cached on disk, serve it rather than failing the request.
		if origPath, ok := s.tmdbOriginalPathFor(artPath); ok {
			if info, statErr := os.Stat(origPath); statErr == nil && !info.IsDir() && info.Size() > 0 {
				resolved = origPath
				err = nil
			}
		}
		if err != nil {
			return "", false, err
		}
	}
	artDir := s.getArtworkDir()
	if bucket == 0 || artDir == "" {
		return resolved, false, nil
	}
	// Sharded TMDB backdrops are stored at w1280 so clients that omit ?w= never pull raw 4K
	// files. When a request asks for a bucket above 1280, use the cached TMDB original if
	// already on disk; otherwise serve w1280 immediately (as a non-cacheable fallback) and
	// materialize the original in the background for subsequent views.
	if bucket > 1280 {
		upgraded, pending := s.resolveOrQueueTMDBOriginal(resolved)
		if upgraded != "" {
			resolved = upgraded
		} else if pending {
			return resolved, true, nil
		}
	}
	return s.resolveThumbFromFile(ctx, resolved, bucket)
}

func (s *Service) resolveThumbFromFile(ctx context.Context, resolved string, bucket int) (path string, fallback bool, err error) {
	artDir := s.getArtworkDir()
	if bucket == 0 || artDir == "" {
		return resolved, false, nil
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return resolved, false, nil
	}

	srcSum := sha256.Sum256([]byte(fmt.Sprintf("%s|%d|%d", resolved, info.ModTime().UnixNano(), info.Size())))
	srcKey := hex.EncodeToString(srcSum[:16])
	thumbPath := filepath.Join(artDir, ArtworkThumbsDirName, srcKey[:2], fmt.Sprintf("%s_w%d.jpg", srcKey, bucket))
	markerPath := thumbPath + passthroughSuffix
	if ti, statErr := os.Stat(thumbPath); statErr == nil && !ti.IsDir() && ti.Size() > 0 {
		touchThumb(thumbPath, ti)
		return thumbPath, false, nil
	}
	if mi, statErr := os.Stat(markerPath); statErr == nil && !mi.IsDir() {
		touchThumb(markerPath, mi)
		return resolved, false, nil
	}

	call := &thumbCall{done: make(chan struct{})}
	if existing, loaded := thumbInFlight.LoadOrStore(thumbPath, call); loaded {
		c := existing.(*thumbCall)
		select {
		case <-c.done:
			if c.err == nil && c.path != "" {
				return c.path, false, nil
			}
			return resolved, true, nil
		case <-ctx.Done():
			return resolved, true, nil
		}
	}

	defer func() {
		thumbInFlight.Delete(thumbPath)
		close(call.done)
	}()

	select {
	case thumbSem <- struct{}{}:
	case <-ctx.Done():
		call.err = ctx.Err()
		return resolved, true, nil
	}
	outPath, passthrough, genErr := generateThumb(resolved, srcKey, thumbPath, bucket)
	<-thumbSem
	if passthrough {
		writePassthroughMarker(markerPath)
		call.path = resolved
		return resolved, false, nil
	}
	if genErr != nil {
		call.err = genErr
		return resolved, true, nil
	}
	call.path = outPath
	return outPath, false, nil
}

// touchThumb refreshes a cached thumbnail's mtime at most once per thumbTouchInterval, so
// maintenance can tell recently served thumbnails from ones whose source changed or vanished.
func touchThumb(path string, info os.FileInfo) {
	if time.Since(info.ModTime()) < thumbTouchInterval {
		return
	}
	now := time.Now()
	_ = os.Chtimes(path, now, now)
}

func writePassthroughMarker(markerPath string) {
	if err := os.MkdirAll(filepath.Dir(markerPath), 0o755); err != nil {
		return
	}
	if f, err := os.OpenFile(markerPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644); err == nil {
		_ = f.Close()
	}
}

// tmdbBackdropMapper resolves sharded <artworkDir>/tmdb/w1280/<shard>/<file> paths onto
// their <artworkDir>/tmdb/original/<shard>/<file> siblings without repeatedly locking s.mu
// or recomputing root paths across large loops.
type tmdbBackdropMapper struct {
	artDir    string
	w1280Root string
	absW1280  string
}

func (s *Service) newTMDBBackdropMapper() (tmdbBackdropMapper, bool) {
	artDir := s.getArtworkDir()
	if artDir == "" {
		return tmdbBackdropMapper{}, false
	}
	w1280Root := filepath.Clean(filepath.Join(artDir, "tmdb", "w1280"))
	absW1280 := w1280Root
	if !filepath.IsAbs(absW1280) {
		if abs, err := filepath.Abs(absW1280); err == nil {
			absW1280 = abs
		}
	}
	return tmdbBackdropMapper{
		artDir:    artDir,
		w1280Root: w1280Root,
		absW1280:  absW1280,
	}, true
}

func (m tmdbBackdropMapper) originalPath(artPath string) (string, bool) {
	if m.artDir == "" || artPath == "" {
		return "", false
	}
	root := m.w1280Root
	cleanResolved := filepath.Clean(artPath)
	if filepath.IsAbs(root) != filepath.IsAbs(cleanResolved) {
		root = m.absW1280
		if !filepath.IsAbs(cleanResolved) {
			if absRes, err := filepath.Abs(cleanResolved); err == nil {
				cleanResolved = absRes
			}
		}
	}
	rel, err := filepath.Rel(root, cleanResolved)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return "", false
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) != 2 {
		return "", false
	}
	return filepath.Join(m.artDir, "tmdb", "original", parts[0], parts[1]), true
}

// tmdbOriginalPathFor maps a sharded <artworkDir>/tmdb/w1280/<shard>/<file> path onto
// its <artworkDir>/tmdb/original/<shard>/<file> sibling. Returns ("", false) for
// non-TMDB paths (sidecars, custom uploads, posters, etc.).
func (s *Service) tmdbOriginalPathFor(artPath string) (string, bool) {
	m, ok := s.newTMDBBackdropMapper()
	if !ok {
		return "", false
	}
	return m.originalPath(artPath)
}

// resolveOrQueueTMDBOriginal maps a sharded <artworkDir>/tmdb/w1280/<shard>/<file> path onto
// <artworkDir>/tmdb/original/<shard>/<file>. If the original is already on disk, it is
// returned immediately. Otherwise, when a LazyArtFetcher is configured and the path is not in
// the negative cache, an asynchronous background fetch is started and pending=true is returned
// so the caller can serve the w1280 fallback without blocking.
func (s *Service) resolveOrQueueTMDBOriginal(resolved string) (origPath string, pending bool) {
	candidate, ok := s.tmdbOriginalPathFor(resolved)
	if !ok {
		return "", false
	}
	if info, statErr := os.Stat(candidate); statErr == nil && !info.IsDir() && info.Size() > 0 {
		origUpgradeFail.Delete(candidate)
		return candidate, false
	}
	fetcher, ok := s.lazyArtFetcher()
	if !ok {
		return "", false
	}
	if exp, failed := origUpgradeFail.Load(candidate); failed {
		if time.Now().Before(exp.(time.Time)) {
			return "", true
		}
		origUpgradeFail.Delete(candidate)
	}
	if _, already := origUpgradeInFlight.LoadOrStore(candidate, struct{}{}); !already {
		negTTL := origUpgradeNegTTL
		go func() {
			defer origUpgradeInFlight.Delete(candidate)
			bgCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			select {
			case origUpgradeSem <- struct{}{}:
				defer func() { <-origUpgradeSem }()
			case <-bgCtx.Done():
				return
			}
			if _, fetchErr := fetcher.EnsureArtwork(bgCtx, candidate); fetchErr != nil {
				origUpgradeFail.Store(candidate, time.Now().Add(negTTL))
				return
			}
			origUpgradeFail.Delete(candidate)
		}()
	}
	return "", true
}

// generateThumb writes a targetW-wide JPEG of srcPath to dstPath. passthrough reports that the
// original should be served for this bucket from now on (and is recorded by the caller), as
// opposed to a transient error that is retried on the next request.
func generateThumb(srcPath, srcKey, dstPath string, targetW int) (out string, passthrough bool, err error) {
	f, err := os.Open(srcPath)
	if err != nil {
		return "", false, err
	}
	cfg, _, cfgErr := image.DecodeConfig(f)
	_ = f.Close()
	if cfgErr != nil {
		// Unsupported or unreadable format: serve the original without re-parsing it every time.
		return "", true, cfgErr
	}
	if cfg.Width <= targetW || cfg.Width <= 0 || cfg.Height <= 0 {
		// Source is already small enough; serve original without re-encoding.
		return "", true, nil
	}
	if int64(cfg.Width)*int64(cfg.Height) > maxThumbSourcePixels {
		return "", true, nil
	}

	src, err := decodeShared(srcKey, srcPath)
	if err != nil {
		return "", false, err
	}
	if o, ok := src.(interface{ Opaque() bool }); ok && !o.Opaque() {
		// The JPEG output has no alpha channel: keep transparent artwork (logos, PNG uploads) as is.
		return "", true, nil
	}
	b := src.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= targetW || srcW <= 0 || srcH <= 0 {
		return "", true, nil
	}

	targetH := max(1, (srcH*targetW+srcW/2)/srcW)
	dst := downscaleBox(src, targetW, targetH)

	if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
		return "", false, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dstPath), ".thumb-*.tmp")
	if err != nil {
		return "", false, err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := jpeg.Encode(tmp, dst, &jpeg.Options{Quality: 82}); err != nil {
		_ = tmp.Close()
		return "", false, err
	}
	if err := tmp.Close(); err != nil {
		return "", false, err
	}
	if err := os.Rename(tmpName, dstPath); err != nil {
		return "", false, err
	}
	cleanup = false
	return dstPath, false, nil
}

// decodeShared decodes srcPath once for all concurrent callers asking for the same source
// (e.g. the 360 and 1280 buckets of one backdrop requested together). Nothing is retained
// after the last concurrent caller is served.
func decodeShared(srcKey, srcPath string) (image.Image, error) {
	call := &decodeCall{done: make(chan struct{})}
	if existing, loaded := decodeInFlight.LoadOrStore(srcKey, call); loaded {
		c := existing.(*decodeCall)
		<-c.done
		return c.img, c.err
	}
	defer func() {
		decodeInFlight.Delete(srcKey)
		close(call.done)
	}()
	f, err := os.Open(srcPath)
	if err != nil {
		call.err = err
		return nil, err
	}
	defer f.Close()
	call.img, _, call.err = image.Decode(f)
	return call.img, call.err
}

type areaSpan struct {
	i0, i1 int
	w0, w1 uint32 // 16-bit fractional weights for endpoints; interior samples have weight 65536
	inv    uint64 // fixed-point reciprocal (1<<32)/totalWeight
}

func buildAreaSpans(srcLen, dstLen int) []areaSpan {
	spans := make([]areaSpan, dstLen)
	scale := float64(srcLen) / float64(dstLen)
	for d := 0; d < dstLen; d++ {
		f0 := float64(d) * scale
		f1 := float64(d+1) * scale
		i0 := int(f0)
		i1 := int(f1)
		if i1 >= srcLen {
			i1 = srcLen - 1
			f1 = float64(srcLen)
		}
		var w0, w1 uint32
		if i0 == i1 {
			w0 = uint32((f1 - f0) * 65536.0)
			if w0 == 0 {
				w0 = 1
			}
		} else {
			w0 = uint32((float64(i0+1) - f0) * 65536.0)
			w1 = uint32((f1 - float64(i1)) * 65536.0)
			if w1 == 0 {
				i1--
				w1 = 65536
			}
		}
		total := uint64(w0)
		if i1 > i0 {
			total += uint64(w1) + uint64(i1-i0-1)*65536
		}
		spans[d] = areaSpan{i0: i0, i1: i1, w0: w0, w1: w1, inv: (1 << 32) / total}
	}
	return spans
}

// downscaleBox performs separable exact fractional area-averaging from src into an opaque RGBA
// image of size (dstW, dstH). Pure Go with zero CGO or external dependencies; handles non-integer
// ratios (such as 3840->2560 or 1920->1280) without alternating-pixel aliasing and processes one
// source row at a time to avoid allocating a full-resolution RGB copy.
func downscaleBox(src image.Image, dstW, dstH int) *image.RGBA {
	sb := src.Bounds()
	srcW := sb.Dx()
	srcH := sb.Dy()

	// Horizontal pass: extract one source row into rowBuf and write dstW RGB pixels into tmp.
	rowBuf := make([]uint8, srcW*3)
	tmp := make([]uint8, dstW*srcH*3)
	xSpans := buildAreaSpans(srcW, dstW)

	ycbcr, isYCbCr := src.(*image.YCbCr)
	rgba, isRGBA := src.(*image.RGBA)
	nrgba, isNRGBA := src.(*image.NRGBA)

	for y := 0; y < srcH; y++ {
		sy := sb.Min.Y + y
		switch {
		case isYCbCr:
			for x := 0; x < srcW; x++ {
				sx := sb.Min.X + x
				yi := ycbcr.YOffset(sx, sy)
				ci := ycbcr.COffset(sx, sy)
				r, g, bl := ycbcrToRGB(ycbcr.Y[yi], ycbcr.Cb[ci], ycbcr.Cr[ci])
				off := x * 3
				rowBuf[off] = r
				rowBuf[off+1] = g
				rowBuf[off+2] = bl
			}
		case isRGBA:
			srcOff := (sy-rgba.Rect.Min.Y)*rgba.Stride + (sb.Min.X-rgba.Rect.Min.X)*4
			for x := 0; x < srcW; x++ {
				off := x * 3
				rowBuf[off] = rgba.Pix[srcOff]
				rowBuf[off+1] = rgba.Pix[srcOff+1]
				rowBuf[off+2] = rgba.Pix[srcOff+2]
				srcOff += 4
			}
		case isNRGBA:
			srcOff := (sy-nrgba.Rect.Min.Y)*nrgba.Stride + (sb.Min.X-nrgba.Rect.Min.X)*4
			for x := 0; x < srcW; x++ {
				off := x * 3
				rowBuf[off] = nrgba.Pix[srcOff]
				rowBuf[off+1] = nrgba.Pix[srcOff+1]
				rowBuf[off+2] = nrgba.Pix[srcOff+2]
				srcOff += 4
			}
		default:
			for x := 0; x < srcW; x++ {
				r, g, bl, _ := src.At(sb.Min.X+x, sy).RGBA()
				off := x * 3
				rowBuf[off] = uint8(r >> 8)
				rowBuf[off+1] = uint8(g >> 8)
				rowBuf[off+2] = uint8(bl >> 8)
			}
		}

		tRow := y * dstW * 3
		for dx, sp := range xSpans {
			off := sp.i0 * 3
			r := uint64(rowBuf[off]) * uint64(sp.w0)
			g := uint64(rowBuf[off+1]) * uint64(sp.w0)
			b := uint64(rowBuf[off+2]) * uint64(sp.w0)
			for sx := sp.i0 + 1; sx < sp.i1; sx++ {
				off += 3
				r += uint64(rowBuf[off]) << 16
				g += uint64(rowBuf[off+1]) << 16
				b += uint64(rowBuf[off+2]) << 16
			}
			if sp.i1 > sp.i0 {
				off = sp.i1 * 3
				r += uint64(rowBuf[off]) * uint64(sp.w1)
				g += uint64(rowBuf[off+1]) * uint64(sp.w1)
				b += uint64(rowBuf[off+2]) * uint64(sp.w1)
			}
			to := tRow + dx*3
			tmp[to] = uint8((r*sp.inv + (1 << 31)) >> 32)
			tmp[to+1] = uint8((g*sp.inv + (1 << 31)) >> 32)
			tmp[to+2] = uint8((b*sp.inv + (1 << 31)) >> 32)
		}
	}

	// Vertical pass: dstW x srcH -> dstW x dstH.
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))
	ySpans := buildAreaSpans(srcH, dstH)
	stride := dstW * 3
	for dy, sp := range ySpans {
		dRow := dy * dst.Stride
		for dx := 0; dx < dstW; dx++ {
			off := sp.i0*stride + dx*3
			r := uint64(tmp[off]) * uint64(sp.w0)
			g := uint64(tmp[off+1]) * uint64(sp.w0)
			b := uint64(tmp[off+2]) * uint64(sp.w0)
			for sy := sp.i0 + 1; sy < sp.i1; sy++ {
				off += stride
				r += uint64(tmp[off]) << 16
				g += uint64(tmp[off+1]) << 16
				b += uint64(tmp[off+2]) << 16
			}
			if sp.i1 > sp.i0 {
				off = sp.i1*stride + dx*3
				r += uint64(tmp[off]) * uint64(sp.w1)
				g += uint64(tmp[off+1]) * uint64(sp.w1)
				b += uint64(tmp[off+2]) * uint64(sp.w1)
			}
			di := dRow + dx*4
			dst.Pix[di] = uint8((r*sp.inv + (1 << 31)) >> 32)
			dst.Pix[di+1] = uint8((g*sp.inv + (1 << 31)) >> 32)
			dst.Pix[di+2] = uint8((b*sp.inv + (1 << 31)) >> 32)
			dst.Pix[di+3] = 255
		}
	}
	return dst
}

func ycbcrToRGB(y, cb, cr uint8) (uint8, uint8, uint8) {
	yy1 := int32(y) * 0x10101
	cb1 := int32(cb) - 128
	cr1 := int32(cr) - 128

	r := yy1 + 91881*cr1
	if uint32(r)&0xff000000 != 0 {
		if r < 0 {
			r = 0
		} else {
			r = 0xffffff
		}
	}
	g := yy1 - 22554*cb1 - 46802*cr1
	if uint32(g)&0xff000000 != 0 {
		if g < 0 {
			g = 0
		} else {
			g = 0xffffff
		}
	}
	b := yy1 + 116130*cb1
	if uint32(b)&0xff000000 != 0 {
		if b < 0 {
			b = 0
		} else {
			b = 0xffffff
		}
	}
	return uint8(r >> 16), uint8(g >> 16), uint8(b >> 16)
}
