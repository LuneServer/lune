package web

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// NewSPAHandler serves a built static web bundle (e.g. lune-web/dist) with
// clean SPA history fallback to index.html and aggressive caching for hashed assets.
//
// Every file, index.html included, is read through an os.Root opened on distDir for
// that request, so a request path can never resolve outside the bundle (no "..",
// absolute paths or escaping symlinks), and a bundle replaced at runtime (a new dist/
// swapped in by rename) is picked up immediately.
func NewSPAHandler(distDir string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			http.NotFound(w, r)
			return
		}

		// Never hijack API, streaming, or OpenAPI endpoints.
		p := r.URL.Path
		if strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/stream/") ||
			p == "/healthz" || p == "/docs" || strings.HasPrefix(p, "/openapi.") {
			http.NotFound(w, r)
			return
		}

		cleaned := path.Clean("/" + p)
		rel := strings.TrimPrefix(cleaned, "/")
		if strings.ContainsRune(rel, '\\') {
			http.NotFound(w, r)
			return
		}
		for _, seg := range strings.Split(rel, "/") {
			if strings.HasPrefix(seg, ".") {
				http.NotFound(w, r)
				return
			}
		}

		root, err := os.OpenRoot(distDir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer root.Close()

		if rel != "" && rel != "index.html" {
			cacheControl := "public, max-age=300"
			if strings.HasPrefix(cleaned, "/assets/") {
				cacheControl = "public, max-age=31536000, immutable"
			}
			if serveFromRoot(w, r, root, rel, cacheControl) {
				return
			}
		}

		// Never fall back to index.html for missing hashed static assets.
		if cleaned == "/assets" || strings.HasPrefix(cleaned, "/assets/") {
			http.NotFound(w, r)
			return
		}

		if !serveFromRoot(w, r, root, "index.html", "no-cache") {
			http.NotFound(w, r)
		}
	})
}

// serveFromRoot serves the regular file rel (slash-separated) from root and reports
// whether it did. Directories and missing files are left to the caller.
func serveFromRoot(w http.ResponseWriter, r *http.Request, root *os.Root, rel, cacheControl string) bool {
	f, err := root.Open(filepath.FromSlash(rel))
	if err != nil {
		return false
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	w.Header().Set("Cache-Control", cacheControl)
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
	return true
}
