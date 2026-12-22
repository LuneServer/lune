package metadata

import (
	"context"
	"strings"
	"testing"
)

func TestFailedTMDBRequestNeverShowsKey(t *testing.T) {
	const fake = "not-a-real-key"
	client := NewTMDBClient(fake, "http://127.0.0.1:1", t.TempDir())
	_, _, err := client.Discover(context.Background(), "trending", "", 1, DiscoverFilter{})
	if err == nil || !strings.Contains(err.Error(), "127.0.0.1:1") {
		t.Fatalf("expected a connection error naming the server, got %v", err)
	}
	if strings.Contains(err.Error(), fake) {
		t.Fatalf("error contains the key: %v", err)
	}
}
