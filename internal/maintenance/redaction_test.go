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
		!strings.Contains(st.LastRun.Errors[0], `Post "[hidden]": EOF`) {
		t.Fatalf("last run = %+v", st.LastRun)
	}
	if out, _ := json.Marshal(st); strings.Contains(string(out), fakeKey) {
		t.Fatalf("status contains the key: %s", out)
	}
}

func TestStatusHidesKeySavedInFullRunAndTaskResults(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	full, _ := json.Marshal(RunReport{StartedAt: now, FinishedAt: now, Trigger: TriggerManual, Errors: []string{savedKeyError}})
	tasks, _ := json.Marshal(map[string]TaskResult{TaskRatings: {FinishedAt: now, Outcome: OutcomeFailed, Error: savedKeyError}})
	for key, raw := range map[string][]byte{LastFullRunSettingKey: full, TaskRunsSettingKey: tasks} {
		if err := db.SetSetting(ctx, key, string(raw)); err != nil {
			t.Fatal(err)
		}
	}

	st := NewService(ctx, db, Options{}).Status()
	if st.LastFullRun == nil || len(st.LastFullRun.Errors) != 1 || !strings.Contains(st.LastFullRun.Errors[0], `Post "[hidden]": EOF`) {
		t.Fatalf("last full run = %+v", st.LastFullRun)
	}
	if got := st.TaskResults[TaskRatings]; got.Outcome != OutcomeFailed || !strings.Contains(got.Error, `Post "[hidden]": EOF`) {
		t.Fatalf("ratings result = %+v", got)
	}
	if out, _ := json.Marshal(st); strings.Contains(string(out), fakeKey) {
		t.Fatalf("status contains the key: %s", out)
	}
}
