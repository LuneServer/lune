package maintenance

import (
	"context"
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func TestNewMediaPassIsNotAFullPass(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	now := time.Now().UTC()
	rep := RunReport{StartedAt: now, FinishedAt: now, Trigger: TriggerNewMedia, Outcome: OutcomeCompleted, TrickplayTotal: 3, TrickplayGenerated: 1}
	load := func() Status {
		raw, _ := json.Marshal(rep)
		if err := db.SetSetting(ctx, LastRunSettingKey, string(raw)); err != nil {
			t.Fatal(err)
		}
		return NewService(ctx, db, Options{}).Status()
	}

	st := load()
	if st.LastFullRun != nil {
		t.Fatalf("new-media pass taken for a full run: %+v", st.LastFullRun)
	}
	if len(st.TaskResults) != 1 || st.TaskResults[TaskTrickplay].Generated != 1 {
		t.Fatalf("task results = %+v, want only trickplay", st.TaskResults)
	}

	rep.Trigger = TriggerScheduled
	st = load()
	if st.LastFullRun == nil || st.TaskResults[TaskArtwork].Outcome != OutcomeCompleted {
		t.Fatalf("scheduled pass: full=%+v tasks=%+v", st.LastFullRun, st.TaskResults)
	}
}

func TestStopAfterTaskFinishedKeepsItsResult(t *testing.T) {
	ctx := context.Background()
	var svc *Service
	var fail error
	svc = NewService(ctx, nil, Options{SyncExternalRatings: func(runCtx context.Context) (RatingsResult, error) {
		svc.CancelRun() // the stop arrives just as the work ends
		<-runCtx.Done()
		return RatingsResult{IMDbMatched: 3}, fail
	}})

	rep, err := svc.runOnce(ctx, TriggerManual, TaskRatings)
	if err != nil || rep.Canceled || rep.Outcome != OutcomeCompleted || !rep.RatingsSynced {
		t.Fatalf("finished task: err=%v report=%+v", err, rep)
	}
	if got := svc.Status().TaskResults[TaskRatings].Outcome; got != OutcomeCompleted {
		t.Fatalf("finished task outcome = %q", got)
	}

	fail = context.Canceled
	rep, err = svc.runOnce(ctx, TriggerManual, TaskRatings)
	if err != nil || !rep.Canceled || rep.Outcome != OutcomeCanceled || rep.RatingsSynced || len(rep.Errors) != 0 {
		t.Fatalf("interrupted task: err=%v report=%+v", err, rep)
	}
}

func TestStopBeforeLaterTasksCancelsTheRun(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var svc *Service
	svc = NewService(ctx, db, Options{DataDir: t.TempDir(), SyncExternalRatings: func(runCtx context.Context) (RatingsResult, error) {
		svc.CancelRun()
		<-runCtx.Done()
		return RatingsResult{}, nil
	}})
	rep, err := svc.runOnce(ctx, TriggerManual, "") // the backup comes after ratings
	if err != nil || !rep.Canceled || rep.Outcome != OutcomeCanceled || rep.DatabaseBackedUp {
		t.Fatalf("err=%v report=%+v", err, rep)
	}
	if got := svc.Status().TaskResults[TaskRatings].Outcome; got != OutcomeCompleted {
		t.Fatalf("ratings outcome = %q", got)
	}
}
