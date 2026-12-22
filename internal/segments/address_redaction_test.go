package segments

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestSegmentErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	const key = "not-a-real-key"
	base := "http://" + key + "@127.0.0.1:1"
	_, theErr := (&TheIntroDBClient{BaseURL: base}).Media(context.Background(), theIntroDBQuery{param: "tmdb_id", id: "1"})
	_, introErr := (&IntroDBClient{BaseURL: base, HTTP: http.DefaultClient}).Segments(context.Background(), IntroDBQuery{IMDBID: "tt1"})
	for _, err := range []error{theErr, introErr} {
		if err == nil || !strings.Contains(err.Error(), "127.0.0.1:1") || strings.Contains(err.Error(), key) {
			t.Errorf("error = %v", err)
		}
	}
}
