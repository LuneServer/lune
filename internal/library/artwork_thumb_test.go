package library

import (
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"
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
		{1200, 0},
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
