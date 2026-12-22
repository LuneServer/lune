package ratings

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

const fakeMDBListKey = "not-a-real-key"

func TestFailedRequestNeverShowsMDBListKey(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	seedLibraryAndItems(t, st)
	var logs bytes.Buffer
	svc := NewService(st, Options{
		DataDir:        t.TempDir(),
		MDBListBaseURL: "http://127.0.0.1:1",
		Logger:         slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
	})
	if _, err := svc.UpdateConfig(ctx, UpdateRatingsConfig{MDBListAPIKey: fakeMDBListKey}); err != nil {
		t.Fatal(err)
	}

	rep, err := svc.Sync(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rep.MDBListError, "127.0.0.1:1") {
		t.Fatalf("expected a connection error naming the server, got %q", rep.MDBListError)
	}
	tested, err := svc.TestMDBListKey(ctx, "")
	if err != nil || tested.OK {
		t.Fatalf("test = %+v, %v; want a failed connection", tested, err)
	}
	_, batchErr := svc.fetchMDBListBatch(ctx, fakeMDBListKey, "tmdb", "movie", []store.RatingTarget{{LookupKey: "k", TMDBID: "1"}})
	saved, _ := st.GetSetting(ctx, ratingsLastSyncKey)
	status, _ := json.Marshal(svc.Status(ctx))
	for name, text := range map[string]string{
		"report": rep.Err().Error(), "test result": tested.Message, "batch error": batchErr.Error(),
		"saved report": saved, "status": string(status), "log": logs.String(),
	} {
		if strings.Contains(text, fakeMDBListKey) {
			t.Errorf("%s contains the key: %s", name, text)
		}
	}
}

func TestStatusHidesKeySavedByOlderVersion(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	svc := NewService(st, Options{})
	svc.saveLastSync(ctx, RatingsSyncReport{
		IMDbMatched:  7,
		MDBListError: `Post "https://mdblist.invalid/imdb/movie?apikey=` + fakeMDBListKey + `": dial tcp: timeout`,
	})
	got := svc.Status(ctx).LastSync
	want := `Post "https://mdblist.invalid/imdb/movie?apikey=[hidden]": dial tcp: timeout`
	if got == nil || got.MDBListError != want || got.IMDbMatched != 7 {
		t.Fatalf("last sync = %+v, want error %q", got, want)
	}
}

func TestIMDbErrorsNeverShowTheKeyInTheAddress(t *testing.T) {
	st := openTestStore(t)
	seedLibraryAndItems(t, st)
	svc := NewService(st, Options{DataDir: t.TempDir(), IMDbDatasetURL: "http://" + fakeMDBListKey + "@127.0.0.1:1"})
	rep, err := svc.Sync(context.Background(), true)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rep.IMDbError, "127.0.0.1:1") || strings.Contains(rep.IMDbError, fakeMDBListKey) {
		t.Errorf("error = %q", rep.IMDbError)
	}
}
