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
	"sync"
	"time"
)

// NormalizeArtworkWidth maps an optional requested thumbnail width (?w=) onto a small
// fixed set of safe buckets (160, 360, 720, 1280) so arbitrary query parameters cannot cause
// unbounded thumbnail cache growth. Zero means serve the original image untouched.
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

var (
	thumbInFlight  sync.Map // thumbPath -> *thumbCall
	decodeInFlight sync.Map // source key -> *decodeCall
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
func (s *Service) ResolveArtworkSized(ctx context.Context, artPath string, requestedWidth int) (string, error) {
	resolved, err := s.ResolveArtwork(ctx, artPath)
	if err != nil {
		return "", err
	}
	bucket := NormalizeArtworkWidth(requestedWidth)
	if bucket == 0 || s.artworkDir == "" {
		return resolved, nil
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() || info.Size() == 0 {
		return resolved, nil
	}

	srcSum := sha256.Sum256([]byte(fmt.Sprintf("%s|%d|%d", resolved, info.ModTime().UnixNano(), info.Size())))
	srcKey := hex.EncodeToString(srcSum[:16])
	thumbPath := filepath.Join(s.artworkDir, ArtworkThumbsDirName, srcKey[:2], fmt.Sprintf("%s_w%d.jpg", srcKey, bucket))
	markerPath := thumbPath + passthroughSuffix
	if ti, statErr := os.Stat(thumbPath); statErr == nil && !ti.IsDir() && ti.Size() > 0 {
		touchThumb(thumbPath, ti)
		return thumbPath, nil
	}
	if mi, statErr := os.Stat(markerPath); statErr == nil && !mi.IsDir() {
		touchThumb(markerPath, mi)
		return resolved, nil
	}

	call := &thumbCall{done: make(chan struct{})}
	if existing, loaded := thumbInFlight.LoadOrStore(thumbPath, call); loaded {
		c := existing.(*thumbCall)
		select {
		case <-c.done:
			if c.err == nil && c.path != "" {
				return c.path, nil
			}
			return resolved, nil
		case <-ctx.Done():
			return resolved, nil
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
		return resolved, nil
	}
	outPath, passthrough, genErr := generateThumb(resolved, srcKey, thumbPath, bucket)
	<-thumbSem
	if passthrough {
		writePassthroughMarker(markerPath)
		call.path = resolved
		return resolved, nil
	}
	if genErr != nil {
		call.err = genErr
		return resolved, nil
	}
	call.path = outPath
	return outPath, nil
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

// downscaleBox performs area-averaging downscaling from src into an opaque RGBA image of size (dstW, dstH).
// Pure Go with zero CGO or external dependencies; preserves sharp edges without aliasing on poster art.
func downscaleBox(src image.Image, dstW, dstH int) *image.RGBA {
	sb := src.Bounds()
	srcW := sb.Dx()
	srcH := sb.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, dstW, dstH))

	// Fast path for *image.YCbCr / *image.RGBA / *image.NRGBA could be specialized,
	// while src.At works for all stdlib image types and executes in a few ms for 780x1170 posters.
	// Pre-extract 8-bit RGB once so the inner box loop avoids repeated interface dispatch.
	rgb := make([]uint8, srcW*srcH*3)
	switch img := src.(type) {
	case *image.YCbCr:
		for y := 0; y < srcH; y++ {
			sy := sb.Min.Y + y
			row := y * srcW * 3
			for x := 0; x < srcW; x++ {
				sx := sb.Min.X + x
				yi := img.YOffset(sx, sy)
				ci := img.COffset(sx, sy)
				r, g, bl := ycbcrToRGB(img.Y[yi], img.Cb[ci], img.Cr[ci])
				off := row + x*3
				rgb[off] = r
				rgb[off+1] = g
				rgb[off+2] = bl
			}
		}
	case *image.RGBA:
		for y := 0; y < srcH; y++ {
			srcOff := (sb.Min.Y+y-img.Rect.Min.Y)*img.Stride + (sb.Min.X-img.Rect.Min.X)*4
			dstOff := y * srcW * 3
			for x := 0; x < srcW; x++ {
				rgb[dstOff] = img.Pix[srcOff]
				rgb[dstOff+1] = img.Pix[srcOff+1]
				rgb[dstOff+2] = img.Pix[srcOff+2]
				srcOff += 4
				dstOff += 3
			}
		}
	case *image.NRGBA:
		for y := 0; y < srcH; y++ {
			srcOff := (sb.Min.Y+y-img.Rect.Min.Y)*img.Stride + (sb.Min.X-img.Rect.Min.X)*4
			dstOff := y * srcW * 3
			for x := 0; x < srcW; x++ {
				rgb[dstOff] = img.Pix[srcOff]
				rgb[dstOff+1] = img.Pix[srcOff+1]
				rgb[dstOff+2] = img.Pix[srcOff+2]
				srcOff += 4
				dstOff += 3
			}
		}
	default:
		for y := 0; y < srcH; y++ {
			sy := sb.Min.Y + y
			row := y * srcW * 3
			for x := 0; x < srcW; x++ {
				r, g, bl, _ := src.At(sb.Min.X+x, sy).RGBA()
				off := row + x*3
				rgb[off] = uint8(r >> 8)
				rgb[off+1] = uint8(g >> 8)
				rgb[off+2] = uint8(bl >> 8)
			}
		}
	}

	for dy := 0; dy < dstH; dy++ {
		y0 := (dy * srcH) / dstH
		y1 := ((dy + 1) * srcH) / dstH
		if y1 <= y0 {
			y1 = min(srcH, y0+1)
		}
		dRow := dy * dst.Stride
		for dx := 0; dx < dstW; dx++ {
			x0 := (dx * srcW) / dstW
			x1 := ((dx + 1) * srcW) / dstW
			if x1 <= x0 {
				x1 = min(srcW, x0+1)
			}
			var rSum, gSum, bSum, count uint32
			for sy := y0; sy < y1; sy++ {
				base := sy*srcW*3 + x0*3
				for sx := x0; sx < x1; sx++ {
					rSum += uint32(rgb[base])
					gSum += uint32(rgb[base+1])
					bSum += uint32(rgb[base+2])
					base += 3
					count++
				}
			}
			di := dRow + dx*4
			dst.Pix[di] = uint8(rSum / count)
			dst.Pix[di+1] = uint8(gSum / count)
			dst.Pix[di+2] = uint8(bSum / count)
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
