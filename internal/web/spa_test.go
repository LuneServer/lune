package web

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSPAHandler(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>lune-web</html>"), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, "assets"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log('lune')"), 0o644)

	h := NewSPAHandler(dir)

	// Static asset served with immutable cache header.
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log('lune')" {
		t.Fatalf("static asset: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// Missing paths under /assets/ return 404 (never fall back to index.html).
	for _, p := range []string{"/assets/does-not-exist.js", "/assets", "/assets/"} {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("missing asset %q: status=%d, want 404", p, rec.Code)
		}
	}

	// Client-side route falls back to index.html.
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/console/libraries", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "<html>lune-web</html>" {
		t.Fatalf("spa fallback: status=%d body=%q", rec.Code, rec.Body.String())
	}

	// Unknown /api/* route stays 404 (never hijacked by SPA).
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/does-not-exist", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("api 404: status=%d, want 404", rec.Code)
	}

	// Dotfiles are rejected with 404 even if present on disk.
	_ = os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET=1"), 0o644)
	_ = os.MkdirAll(filepath.Join(dir, ".git"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, ".git", "config"), []byte("[core]"), 0o644)
	for _, p := range []string{"/.env", "/.git/config", "/assets/../.env"} {
		rec = httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("dotfile %q: status=%d, want 404", p, rec.Code)
		}
	}
}

func TestSPAHandlerStaysInsideBundle(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "dist")
	_ = os.MkdirAll(filepath.Join(dir, "assets"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>lune-web</html>"), 0o644)
	_ = os.WriteFile(filepath.Join(parent, "secret.txt"), []byte("SECRET"), 0o644)
	// A symlink inside the bundle that points outside it must not be followed.
	_ = os.Symlink(filepath.Join(parent, "secret.txt"), filepath.Join(dir, "assets", "leak.txt"))

	h := NewSPAHandler(dir)
	for _, p := range []string{
		"/../secret.txt",
		"/assets/../../secret.txt",
		"/%2e%2e/secret.txt",
		"/assets/..%2f..%2fsecret.txt",
		`/assets/..\..\secret.txt`,
		"/assets/leak.txt",
	} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.URL.Path = p
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if strings.Contains(rec.Body.String(), "SECRET") {
			t.Fatalf("%q leaked a file outside the bundle: status=%d", p, rec.Code)
		}
	}
}

func TestSPAHandlerBundleCreatedAfterStart(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "dist")
	h := NewSPAHandler(dir)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing bundle: status=%d, want 404", rec.Code)
	}

	_ = os.MkdirAll(filepath.Join(dir, "assets"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("ok"), 0o644)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/app.js", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "ok" {
		t.Fatalf("bundle after start: status=%d body=%q", rec.Code, rec.Body.String())
	}
}

func TestSPAHandlerFollowsReplacedBundle(t *testing.T) {
	parent := t.TempDir()
	writeBundle := func(dir, index, asset string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(index), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "assets", asset), []byte(asset), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	get := func(h http.Handler, p string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, p, nil))
		return rec
	}

	dist := filepath.Join(parent, "dist")
	writeBundle(dist, "<html>v1</html>", "app-v1.js")
	h := NewSPAHandler(dist)
	if rec := get(h, "/assets/app-v1.js"); rec.Code != http.StatusOK {
		t.Fatalf("v1 asset: status=%d", rec.Code)
	}

	// Swap in a new bundle the way a deploy does: build beside it, then rename over.
	next := filepath.Join(parent, "dist.next")
	writeBundle(next, "<html>v2</html>", "app-v2.js")
	if err := os.Rename(dist, filepath.Join(parent, "dist.old")); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(next, dist); err != nil {
		t.Fatal(err)
	}

	if rec := get(h, "/assets/app-v2.js"); rec.Code != http.StatusOK || rec.Body.String() != "app-v2.js" {
		t.Fatalf("v2 asset after swap: status=%d body=%q", rec.Code, rec.Body.String())
	}
	if rec := get(h, "/assets/app-v1.js"); rec.Code != http.StatusNotFound {
		t.Fatalf("v1 asset after swap: status=%d, want 404", rec.Code)
	}
	for _, p := range []string{"/", "/index.html", "/movies/abc"} {
		rec := get(h, p)
		if rec.Code != http.StatusOK || rec.Body.String() != "<html>v2</html>" {
			t.Fatalf("%s after swap: status=%d body=%q", p, rec.Code, rec.Body.String())
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("%s Cache-Control = %q, want no-cache", p, cc)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
			t.Fatalf("%s Content-Type = %q, want text/html", p, ct)
		}
	}
}

func TestSPAHandlerIndexSymlinkOutsideBundleIsNotServed(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "dist")
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(filepath.Join(parent, "secret.html"), []byte("SECRET"), 0o644)
	if err := os.Symlink(filepath.Join(parent, "secret.html"), filepath.Join(dir, "index.html")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	rec := httptest.NewRecorder()
	NewSPAHandler(dir).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/movies", nil))
	if strings.Contains(rec.Body.String(), "SECRET") {
		t.Fatalf("index.html symlink escaped the bundle: status=%d", rec.Code)
	}
}
