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
	"sync"
)

// NormalizeArtworkWidth maps an optional requested thumbnail width (?w=) onto a small
// fixed set of safe buckets (160, 360, 720) so arbitrary query parameters cannot cause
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
	default:
		return 0
	}
}

var thumbInFlight sync.Map // cacheKey string -> *thumbCall

type thumbCall struct {
	done chan struct{}
	path string
	err  error
}

// ResolveArtworkSized resolves artPath and, when requestedWidth maps to a supported
// thumbnail bucket smaller than the source image, generates and caches a resized JPEG
// under <artworkDir>/thumbs/. Unsupported formats or decode errors fall back to the
// original file so artwork always renders.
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

	sum := sha256.Sum256([]byte(fmt.Sprintf("%s|%d|%d|%d", resolved, info.ModTime().UnixNano(), info.Size(), bucket)))
	key := hex.EncodeToString(sum[:16])
	thumbPath := filepath.Join(s.artworkDir, "thumbs", key[:2], fmt.Sprintf("%s_w%d.jpg", key, bucket))
	if ti, statErr := os.Stat(thumbPath); statErr == nil && !ti.IsDir() && ti.Size() > 0 {
		return thumbPath, nil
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

	outPath, genErr := generateThumb(resolved, thumbPath, bucket)
	if genErr != nil {
		call.err = genErr
		return resolved, nil
	}
	call.path = outPath
	return outPath, nil
}

func generateThumb(srcPath, dstPath string, targetW int) (string, error) {
	f, err := os.Open(srcPath)
	if err != nil {
		return "", err
	}
	defer f.Close()

	src, _, err := image.Decode(f)
	if err != nil {
		return "", err
	}
	b := src.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= targetW || srcW <= 0 || srcH <= 0 {
		// Source is already small enough; serve original without re-encoding.
		return srcPath, nil
	}

	targetH := max(1, (srcH*targetW+srcW/2)/srcW)
	dst := downscaleBox(src, targetW, targetH)

	if err := os.MkdirAll(filepath.Dir(dstPath), 0o755); err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dstPath), ".thumb-*.tmp")
	if err != nil {
		return "", err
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
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmpName, dstPath); err != nil {
		return "", err
	}
	cleanup = false
	return dstPath, nil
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
