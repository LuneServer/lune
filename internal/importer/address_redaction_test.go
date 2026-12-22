package importer

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
)

func TestImportErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	const key = "not-a-real-key"
	ctx := context.Background()
	for _, base := range []string{"http://" + key + "@127.0.0.1:1", "http://user:" + key + "/x@plex"} {
		for name, err := range map[string]error{
			"plex":     plexGetJSON(ctx, http.DefaultClient, base, "/library", "t", nil),
			"jellyfin": jellyfinGetJSON(ctx, http.DefaultClient, "jellyfin", base, "/Users", "t", nil),
		} {
			if err == nil || strings.Contains(err.Error(), key) || (!errors.Is(err, ErrUpstream) && !errors.Is(err, ErrInvalidInput)) {
				t.Errorf("%s: %v", name, err)
			}
		}
	}
}
