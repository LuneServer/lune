package metadata

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestArtworkErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	const key = "not-a-real-key"
	c := &TMDBClient{httpClient: http.DefaultClient, imageBase: "http://" + key + "@127.0.0.1:1/"}
	dir := t.TempDir()
	_, err := c.fetchAndSaveArtwork(context.Background(), dir, dir+"/a.jpg", "w500/a.jpg")
	if err == nil || !strings.Contains(err.Error(), "127.0.0.1:1") || strings.Contains(err.Error(), key) {
		t.Errorf("error = %v", err)
	}
}
