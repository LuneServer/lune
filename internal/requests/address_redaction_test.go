package requests

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestArrErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	const key = "not-a-real-key"
	c := NewArrClient(http.DefaultClient)
	down := ArrInstanceConfig{URL: "http://" + key + "@127.0.0.1:1", APIKey: "k", QualityProfileID: 1, RootFolder: "/movies"}
	_, sendErr := c.AddMovie(context.Background(), down, 1, "Film")
	if sendErr == nil || !strings.Contains(sendErr.Error(), "127.0.0.1:1") {
		t.Fatalf("expected a connection error naming the server, got %v", sendErr)
	}
	_, urlErr := validateArrBaseURL("http://user:" + key + "/x@radarr")
	for _, err := range []error{sendErr, urlErr} {
		if err == nil || strings.Contains(err.Error(), key) {
			t.Errorf("error = %v", err)
		}
	}
	if res := c.TestConnection(context.Background(), "radarr", down.URL, "k"); res.OK || strings.Contains(res.Error, key) {
		t.Errorf("test = %+v", res)
	}
}
