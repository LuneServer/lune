package security

import (
	"net/http"
	"strings"
)

const (
	DefaultMaxBodyBytes int64 = 1 << 20 // 1 MiB
	AvatarMaxBodyBytes  int64 = 4 << 20 // 4 MiB (avatar handler enforces 2 MiB image cap)
	// ImageUploadMaxBodyBytes covers poster/backdrop uploads (handlers enforce a 10 MiB cap).
	ImageUploadMaxBodyBytes int64 = 11 << 20
	// SubtitleUploadMaxBodyBytes covers sidecar subtitle uploads (handlers enforce a 5 MiB cap).
	SubtitleUploadMaxBodyBytes int64 = 6 << 20
	// ImportMaxBodyBytes covers JSON watch-state import payloads for large libraries.
	ImportMaxBodyBytes int64 = 16 << 20
	// BackupUploadMaxBodyBytes covers uploaded SQLite database restore files (512 MiB + 1 MiB framing).
	BackupUploadMaxBodyBytes int64 = (512 << 20) + (1 << 20)
)

// BodyLimitMiddleware caps incoming request bodies at the HTTP layer to prevent
// memory exhaustion from oversized payloads.
func BodyLimitMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil && r.Body != http.NoBody {
			limit := DefaultMaxBodyBytes
			if strings.HasSuffix(r.URL.Path, "/avatar") {
				limit = AvatarMaxBodyBytes
			} else if strings.HasSuffix(r.URL.Path, "/upload") && strings.Contains(r.URL.Path, "/images/") {
				limit = ImageUploadMaxBodyBytes
			} else if strings.HasSuffix(r.URL.Path, "/subtitles/upload") {
				limit = SubtitleUploadMaxBodyBytes
			} else if strings.HasSuffix(r.URL.Path, "/import/watch-state") {
				limit = ImportMaxBodyBytes
			} else if r.URL.Path == "/api/v1/admin/maintenance/restore/upload" {
				limit = BackupUploadMaxBodyBytes
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
		}
		next.ServeHTTP(w, r)
	})
}
