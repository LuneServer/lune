package maintenance

import (
	"context"
	"errors"
	"testing"
)

func TestRatingsTask(t *testing.T) {
	ctx := context.Background()
	calls := 0
	var fail error
	svc := NewService(ctx, nil, Options{SyncExternalRatings: func(context.Context) (RatingsResult, error) {
		calls++
		return RatingsResult{IMDbMatched: 3, MDBListFetched: 2}, fail
	}})

	rep, err := svc.runOnce(ctx, TriggerManual, TaskRatings)
	if err != nil || calls != 1 || !rep.RatingsSynced || rep.RatingsIMDbMatched != 3 || rep.RatingsMDBListFetched != 2 {
		t.Fatalf("single task: err=%v calls=%d report=%+v", err, calls, rep)
	}

	if _, err := svc.runOnce(ctx, TriggerScheduled, ""); err != nil || calls != 2 {
		t.Fatalf("full pass: err=%v calls=%d", err, calls)
	}

	off := false
	cfg := DefaultConfig()
	cfg.SyncExternalRatings = &off
	if _, err := svc.UpdateConfig(ctx, cfg); err != nil {
		t.Fatal(err)
	}
	// An update that omits the field keeps it off.
	cfg.SyncExternalRatings = nil
	st, err := svc.UpdateConfig(ctx, cfg)
	if err != nil || *st.Config.SyncExternalRatings {
		t.Fatalf("omitted field: err=%v config=%+v", err, st.Config)
	}
	if _, err := svc.runOnce(ctx, TriggerScheduled, ""); err != nil || calls != 2 {
		t.Fatalf("disabled full pass: err=%v calls=%d", err, calls)
	}

	fail = errors.New("boom")
	rep, err = svc.runOnce(ctx, TriggerManual, TaskRatings)
	if err != nil || rep.RatingsSynced || len(rep.Errors) != 1 {
		t.Fatalf("failure: err=%v report=%+v", err, rep)
	}
}
