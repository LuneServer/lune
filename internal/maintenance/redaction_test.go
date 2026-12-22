package maintenance

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

const (
	fakeKey       = "not-a-real-key"
	savedKeyError = `external ratings: mdblist: Post "https://mdblist.invalid/imdb/movie?apikey=` + fakeKey + `": EOF`
)

func TestStatusHidesKeySavedByOlderVersion(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	raw, _ := json.Marshal(RunReport{StartedAt: now, FinishedAt: now, Trigger: TriggerManual, Errors: []string{savedKeyError, "db optimize: busy"}})
	if err := db.SetSetting(ctx, LastRunSettingKey, string(raw)); err != nil {
		t.Fatal(err)
	}

	st := NewService(ctx, db, Options{}).Status()
	if st.LastRun == nil || len(st.LastRun.Errors) != 2 || st.LastRun.Errors[1] != "db optimize: busy" ||
		!strings.Contains(st.LastRun.Errors[0], "apikey=[hidden]") {
		t.Fatalf("last run = %+v", st.LastRun)
	}
	if out, _ := json.Marshal(st); strings.Contains(string(out), fakeKey) {
		t.Fatalf("status contains the key: %s", out)
	}
}
