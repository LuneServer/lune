package security

import (
	"context"
	"strings"
	"testing"
)

// What is shown says why it failed, without the address. The error for the log keeps the server.
func TestCrowdSecErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	const key = "not-a-real-key"
	ctx := context.Background()
	if _, err := ValidateCrowdSecURL("http://user:" + key + "/x@crowdsec"); err == nil || strings.Contains(err.Error(), key) {
		t.Errorf("validate = %v", err)
	}
	down := "http://" + key + "@127.0.0.1:1"
	if ok, msg := TestCrowdSecConnection(ctx, down, "k", ""); ok || !strings.Contains(msg, "refused") || strings.Contains(msg, "127.0.0.1") || strings.Contains(msg, key) {
		t.Errorf("test = %v %q", ok, msg)
	}
	b := &CrowdSecBouncer{httpClient: newCrowdSecHTTPClient(0)}
	err := b.syncOnce(ctx, CrowdSecConfig{URL: down, APIKey: "k"}, true)
	if err == nil || strings.Contains(err.Error(), key) || !strings.Contains(err.Error(), "127.0.0.1:1") ||
		!strings.Contains(b.lastError, "refused") || strings.Contains(b.lastError, "127.0.0.1") || strings.Contains(b.lastError, key) {
		t.Errorf("sync = %v, saved %q", err, b.lastError)
	}
}
