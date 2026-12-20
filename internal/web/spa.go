package web

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
)

// NewSPAHandler serves a built static web bundle (e.g. lune-web/dist) with
// clean SPA history fallback to index.html and aggressive caching for hashed assets.
//
// Every file lookup goes through an os.Root opened on distDir, so a request path can
// never resolve outside the bundle (no "..", absolute paths or escaping symlinks).
func NewSPAHandler(distDir string) http.Handler {
	indexPath := filepath.Join(distDir, "index.html")
	bundle := &distRoot{dir: distDir}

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
		if cleaned == "/" {
			serveIndex(w, r, indexPath)
			return
		}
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

		if root := bundle.get(); root != nil {
			if info, err := root.Stat(filepath.FromSlash(rel)); err == nil && !info.IsDir() {
				if strings.HasPrefix(cleaned, "/assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "public, max-age=300")
				}
				http.FileServerFS(root.FS()).ServeHTTP(w, r)
				return
			}
		}

		// Never fall back to index.html for missing hashed static assets.
		if cleaned == "/assets" || strings.HasPrefix(cleaned, "/assets/") {
			http.NotFound(w, r)
			return
		}

		serveIndex(w, r, indexPath)
	})
}

// distRoot opens the bundle directory on first use and retries until it exists, so the
// server can start before the web bundle is in place.
type distRoot struct {
	dir  string
	mu   sync.Mutex
	root *os.Root
}

func (d *distRoot) get() *os.Root {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.root == nil {
		if root, err := os.OpenRoot(d.dir); err == nil {
			d.root = root
		}
	}
	return d.root
}

func serveIndex(w http.ResponseWriter, r *http.Request, indexPath string) {
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, indexPath)
}
