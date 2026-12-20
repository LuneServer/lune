package library

import (
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
)

func TestNormalizeArtworkWidth(t *testing.T) {
	cases := []struct {
		in, want int
	}{
		{0, 0},
		{-100, 0},
		{100, 160},
		{160, 160},
		{200, 160},
		{360, 360},
		{480, 360},
		{720, 720},
		{800, 720},
		{1200, 1280},
		{1440, 1280},
		{1600, 1920},
		{1920, 1920},
		{2048, 1920},
		{2200, 2560},
		{2560, 2560},
		{2880, 2560},
		{2881, 0},
		{3840, 0},
	}
	for _, tc := range cases {
		if got := NormalizeArtworkWidth(tc.in); got != tc.want {
			t.Errorf("NormalizeArtworkWidth(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestResolveArtworkSized(t *testing.T) {
	dir := t.TempDir()
	srcPath := filepath.Join(dir, "poster.jpg")

	img := image.NewRGBA(image.Rect(0, 0, 780, 1170))
	for y := 0; y < 1170; y++ {
		for x := 0; x < 780; x++ {
			img.SetRGBA(x, y, color.RGBA{R: uint8(x % 256), G: uint8(y % 256), B: 128, A: 255})
		}
	}
	f, err := os.Create(srcPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(f, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}

	// Unbounded / zero width serves original directly.
	orig, err := svc.ResolveArtworkSized(context.Background(), srcPath, 0)
	if err != nil || orig != srcPath {
		t.Fatalf("ResolveArtworkSized(0) = (%q, %v), want %q", orig, err, srcPath)
	}

	// 360px request produces a cached 360x540 thumbnail smaller than original.
	thumb, err := svc.ResolveArtworkSized(context.Background(), srcPath, 360)
	if err != nil {
		t.Fatalf("ResolveArtworkSized(360) err = %v", err)
	}
	if thumb == srcPath {
		t.Fatalf("expected resized thumbnail path, got original")
	}

	tf, err := os.Open(thumb)
	if err != nil {
		t.Fatal(err)
	}
	cfg, _, err := image.DecodeConfig(tf)
	_ = tf.Close()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Width != 360 || cfg.Height != 540 {
		t.Fatalf("thumbnail dimensions = %dx%d, want 360x540", cfg.Width, cfg.Height)
	}

	// Second call hits disk cache and returns the exact same path.
	thumb2, err := svc.ResolveArtworkSized(context.Background(), srcPath, 360)
	if err != nil || thumb2 != thumb {
		t.Fatalf("cached ResolveArtworkSized(360) = (%q, %v), want %q", thumb2, err, thumb)
	}

	// Source smaller than requested width serves original without upscaling.
	smallPath := filepath.Join(dir, "small.jpg")
	smallImg := image.NewRGBA(image.Rect(0, 0, 200, 300))
	sf, _ := os.Create(smallPath)
	_ = jpeg.Encode(sf, smallImg, nil)
	_ = sf.Close()
	gotSmall, err := svc.ResolveArtworkSized(context.Background(), smallPath, 360)
	if err != nil || gotSmall != smallPath {
		t.Fatalf("small image should not upscale: got (%q, %v), want %q", gotSmall, err, smallPath)
	}
}

func writeTestImage(t *testing.T, path string, img image.Image) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if strings.HasSuffix(path, ".png") {
		err = png.Encode(f, img)
	} else {
		err = jpeg.Encode(f, img, &jpeg.Options{Quality: 90})
	}
	if err != nil {
		t.Fatal(err)
	}
}

func thumbFiles(t *testing.T, artworkDir string) (thumbs, markers int) {
	t.Helper()
	_ = filepath.WalkDir(filepath.Join(artworkDir, ArtworkThumbsDirName), func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		switch {
		case strings.HasSuffix(p, passthroughSuffix):
			markers++
		case strings.HasSuffix(p, ".jpg"):
			thumbs++
		}
		return nil
	})
	return thumbs, markers
}

func TestResolveArtworkSizedRecordsPassthrough(t *testing.T) {
	dir := t.TempDir()
	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}

	small := filepath.Join(dir, "small.jpg")
	writeTestImage(t, small, image.NewRGBA(image.Rect(0, 0, 200, 300)))
	for range 2 {
		got, err := svc.ResolveArtworkSized(context.Background(), small, 360)
		if err != nil || got != small {
			t.Fatalf("small source: got (%q, %v), want original", got, err)
		}
	}
	if thumbs, markers := thumbFiles(t, svc.artworkDir); thumbs != 0 || markers != 1 {
		t.Fatalf("small source: %d thumbs, %d markers; want 0 thumbs and 1 passthrough marker", thumbs, markers)
	}
}

func TestResolveArtworkSizedKeepsTransparentPNG(t *testing.T) {
	dir := t.TempDir()
	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}

	logo := filepath.Join(dir, "logo.png")
	img := image.NewNRGBA(image.Rect(0, 0, 800, 400))
	img.SetNRGBA(10, 10, color.NRGBA{R: 255, A: 255}) // the rest stays fully transparent
	writeTestImage(t, logo, img)
	got, err := svc.ResolveArtworkSized(context.Background(), logo, 360)
	if err != nil || got != logo {
		t.Fatalf("transparent PNG: got (%q, %v), want original", got, err)
	}

	opaque := filepath.Join(dir, "opaque.png")
	op := image.NewNRGBA(image.Rect(0, 0, 800, 400))
	for i := 3; i < len(op.Pix); i += 4 {
		op.Pix[i] = 255
	}
	writeTestImage(t, opaque, op)
	got, err = svc.ResolveArtworkSized(context.Background(), opaque, 360)
	if err != nil || got == opaque || !strings.HasSuffix(got, "_w360.jpg") {
		t.Fatalf("opaque PNG: got (%q, %v), want a JPEG thumbnail", got, err)
	}
}

func TestResolveArtworkSizedPixelCap(t *testing.T) {
	prev := maxThumbSourcePixels
	maxThumbSourcePixels = 1000 * 1000
	t.Cleanup(func() { maxThumbSourcePixels = prev })

	dir := t.TempDir()
	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}
	big := filepath.Join(dir, "big.jpg")
	writeTestImage(t, big, image.NewRGBA(image.Rect(0, 0, 1200, 1000))) // 1.2 MP > cap
	got, err := svc.ResolveArtworkSized(context.Background(), big, 360)
	if err != nil || got != big {
		t.Fatalf("over-cap source: got (%q, %v), want original", got, err)
	}
	if thumbs, markers := thumbFiles(t, svc.artworkDir); thumbs != 0 || markers != 1 {
		t.Fatalf("over-cap source: %d thumbs, %d markers; want 0 thumbs and 1 marker", thumbs, markers)
	}

	under := filepath.Join(dir, "under.jpg")
	writeTestImage(t, under, image.NewRGBA(image.Rect(0, 0, 900, 1000)))
	got, err = svc.ResolveArtworkSized(context.Background(), under, 360)
	if err != nil || got == under {
		t.Fatalf("under-cap source: got (%q, %v), want a thumbnail", got, err)
	}
}

func TestResolveArtworkSizedConcurrentBuckets(t *testing.T) {
	dir := t.TempDir()
	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}
	src := filepath.Join(dir, "backdrop.jpg")
	writeTestImage(t, src, image.NewRGBA(image.Rect(0, 0, 3840, 2160)))

	buckets := []int{160, 360, 720, 1280, 1920, 2560, 160, 360, 720, 1280, 1920, 2560}
	results := make(chan string, len(buckets))
	for _, w := range buckets {
		go func() {
			got, err := svc.ResolveArtworkSized(context.Background(), src, w)
			if err != nil {
				t.Error(err)
			}
			results <- got
		}()
	}
	for range buckets {
		if got := <-results; got == src {
			t.Errorf("expected a thumbnail, got original")
		}
	}
	if thumbs, _ := thumbFiles(t, svc.artworkDir); thumbs != 6 {
		t.Fatalf("got %d thumbnails, want 6 (one per bucket)", thumbs)
	}
}

func TestResolveArtworkSizedHiResDimensions(t *testing.T) {
	dir := t.TempDir()
	svc := &Service{artworkDir: filepath.Join(dir, "artwork")}
	src := filepath.Join(dir, "backdrop4k.jpg")
	img := image.NewRGBA(image.Rect(0, 0, 3840, 2160))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = 80, 140, 200, 255
	}
	writeTestImage(t, src, img)

	for _, wantW := range []int{1280, 1920, 2560} {
		wantH := (2160*wantW + 1920) / 3840
		got, err := svc.ResolveArtworkSized(context.Background(), src, wantW)
		if err != nil || got == src {
			t.Fatalf("ResolveArtworkSized(%d) = (%q, %v), want thumbnail", wantW, got, err)
		}
		f, err := os.Open(got)
		if err != nil {
			t.Fatal(err)
		}
		cfg, _, err := image.DecodeConfig(f)
		_ = f.Close()
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Width != wantW || cfg.Height != wantH {
			t.Fatalf("bucket %d: got %dx%d, want %dx%d", wantW, cfg.Width, cfg.Height, wantW, wantH)
		}
	}
}

type stubUpgradeEnricher struct {
	metadata.Enricher
	fetch func(ctx context.Context, localPath string) (string, error)
}

func (s stubUpgradeEnricher) EnsureArtwork(ctx context.Context, localPath string) (string, error) {
	return s.fetch(ctx, localPath)
}

func TestResolveArtworkSizedUpgradesTMDBW1280ForHiRes(t *testing.T) {
	dir := t.TempDir()
	artDir := filepath.Join(dir, "artwork")
	w1280Path := filepath.Join(artDir, "tmdb", "w1280", "ab", "Abc123.jpg")
	if err := os.MkdirAll(filepath.Dir(w1280Path), 0o755); err != nil {
		t.Fatal(err)
	}
	writeTestImage(t, w1280Path, image.NewRGBA(image.Rect(0, 0, 1280, 720)))

	fetchCalls := 0
	svc := &Service{
		artworkDir: artDir,
		enricher: stubUpgradeEnricher{fetch: func(_ context.Context, localPath string) (string, error) {
			fetchCalls++
			if !strings.Contains(filepath.ToSlash(localPath), "/tmdb/original/ab/Abc123.jpg") {
				t.Errorf("unexpected upgrade path %q", localPath)
			}
			if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
				return "", err
			}
			writeTestImage(t, localPath, image.NewRGBA(image.Rect(0, 0, 3840, 2160)))
			return localPath, nil
		}},
	}

	// Requesting <= 1280 must NOT trigger an upstream original upgrade.
	got1280, err := svc.ResolveArtworkSized(context.Background(), w1280Path, 1280)
	if err != nil || got1280 != w1280Path {
		t.Fatalf("w=1280: got (%q, %v), want passthrough %q", got1280, err, w1280Path)
	}
	if fetchCalls != 0 {
		t.Fatalf("w=1280 triggered %d upgrade fetches, want 0", fetchCalls)
	}

	// Requesting 1920 lazily fetches tmdb/original and generates a 1920x1080 thumbnail.
	got1920, err := svc.ResolveArtworkSized(context.Background(), w1280Path, 1920)
	if err != nil || got1920 == w1280Path {
		t.Fatalf("w=1920: got (%q, %v), want resized thumbnail", got1920, err)
	}
	if fetchCalls != 1 {
		t.Fatalf("w=1920 triggered %d upgrade fetches, want 1", fetchCalls)
	}
	f, err := os.Open(got1920)
	if err != nil {
		t.Fatal(err)
	}
	cfg, _, err := image.DecodeConfig(f)
	_ = f.Close()
	if err != nil || cfg.Width != 1920 || cfg.Height != 1080 {
		t.Fatalf("w=1920 dims = %dx%d (err=%v), want 1920x1080", cfg.Width, cfg.Height, err)
	}

	// Subsequent 2560 request reuses the on-disk tmdb/original without calling TMDB again.
	got2560, err := svc.ResolveArtworkSized(context.Background(), w1280Path, 2560)
	if err != nil || got2560 == w1280Path {
		t.Fatalf("w=2560: got (%q, %v), want resized thumbnail", got2560, err)
	}
	if fetchCalls != 1 {
		t.Fatalf("w=2560 triggered extra fetch (%d total), want 1", fetchCalls)
	}
}

func TestThumbSemaphoreCapped(t *testing.T) {
	if got := cap(thumbSem); got < 1 || got > maxConcurrentThumbs {
		t.Fatalf("thumbnail semaphore capacity = %d, want 1..%d", got, maxConcurrentThumbs)
	}
}
