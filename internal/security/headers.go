package security

import "net/http"

// connect-src allows image.tmdb.org (which serves Access-Control-Allow-Origin: *) so the web
// client can fetch Discover artwork to pre-blur the ambient tint instead of falling back to a live
// full-window CSS blur.
const defaultCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https://image.tmdb.org data: blob:; media-src 'self' blob:; connect-src 'self' https://image.tmdb.org; frame-ancestors 'none'; object-src 'none'; base-uri 'self'"

// HeadersMiddleware attaches baseline security headers to all HTTP responses.
func HeadersMiddleware(resolver *ClientIPResolver) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("X-Frame-Options", "DENY")
			h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
			h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
			h.Set("Cross-Origin-Opener-Policy", "same-origin")
			h.Set("Cross-Origin-Resource-Policy", "same-origin")
			h.Set("Content-Security-Policy", defaultCSP)
			isHTTPS := r.TLS != nil
			if !isHTTPS && resolver != nil {
				isHTTPS = resolver.IsHTTPS(r)
			}
			if isHTTPS {
				h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
			}
			next.ServeHTTP(w, r)
		})
	}
}
