package notifications

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

// Outbound channels get the plain sentence; what Radarr or Sonarr said stays in the Console.
func TestFailedRequestEventLeavesOutServiceError(t *testing.T) {
	const raw = "radarr lookup failed: HTTP 503: <html>nginx http://10.0.0.9:7878</html>"
	req := store.MediaRequestWithUser{Username: "maya"}
	year := 2009
	req.MediaType, req.Title, req.Year = "movie", "Moon", &year
	req.Status, req.StatusNote, req.ExternalService = store.RequestStatusFailed, raw, "radarr_anime"

	for _, auto := range []bool{false, true} {
		ev := BuildRequestApprovedEvent(req, "Dev", auto, "https://lune.example")
		b, err := json.Marshal(ev)
		if err != nil {
			t.Fatal(err)
		}
		for _, bad := range []string{"HTTP 503", "nginx", "10.0.0.9", "lookup failed"} {
			if strings.Contains(string(b), bad) {
				t.Errorf("event carries %q: %s", bad, b)
			}
		}
		if !strings.Contains(ev.Message, "it couldn't be sent to Radarr") || ev.Severity != SeverityWarning {
			t.Errorf("unexpected message %q (%s)", ev.Message, ev.Severity)
		}
		// Webhook receivers rely on these names.
		for _, key := range []string{"request_id", "media_type", "is_anime", "tmdb_id", "title", "year", "status", "auto_approved", "external_service", "requested_by"} {
			if _, ok := ev.Data[key]; !ok {
				t.Errorf("data lost %q", key)
			}
		}
		if ev.Data["status"] != store.RequestStatusFailed || ev.Data["external_service"] != "radarr_anime" {
			t.Errorf("data changed: %v", ev.Data)
		}
		if !slices.ContainsFunc(ev.Fields, func(f EventField) bool { return f.Name == "Status" && f.Value == store.RequestStatusFailed }) {
			t.Errorf("fields lost the status: %v", ev.Fields)
		}
	}
}

func TestDownloadAppName(t *testing.T) {
	for _, c := range []struct{ service, media, want string }{
		{"radarr", "movie", "Radarr"}, {"sonarr_anime", "tv", "Sonarr"}, {"", "movie", "Radarr"}, {"", "tv", "Sonarr"},
	} {
		if got := downloadApp(store.MediaRequest{ExternalService: c.service, MediaType: c.media}); got != c.want {
			t.Errorf("downloadApp(%q, %q) = %q, want %q", c.service, c.media, got, c.want)
		}
	}
}
