package api

import (
	"testing"

	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/store"
)

// Scan numbers count files, so they must not reach someone whose age limit hides some of them.
func TestScanStatusForHidesWhatTheUserMayNotSee(t *testing.T) {
	full := library.ScanStatus{LibraryID: "lib", Running: true, Scanned: 3, Total: 9, Added: 2, Updated: 1, Removed: 1, Skipped: 1, Errors: 1,
		LastError: "/films/Hidden.mkv: bad", ErrorSamples: []library.ScanError{{Path: "/films/Hidden.mkv"}}, TargetPath: "/films/Hidden"}

	if got := scanStatusFor(store.User{Role: "admin", MaxContentRating: "PG"}, full); got.Total != 9 || got.LastError == "" || got.TargetPath == "" {
		t.Errorf("admin should see the whole status, got %+v", got)
	}
	if got := scanStatusFor(store.User{Role: "member"}, full); got.Scanned != 3 || got.Total != 9 || got.LastError != "" || got.ErrorSamples != nil || got.TargetPath != "" {
		t.Errorf("member should see progress but no paths, got %+v", got)
	}
	for _, u := range []store.User{{Role: "member", MaxContentRating: "PG"}, {Role: "member", IsKids: true}} {
		got := scanStatusFor(u, full)
		if !got.Running || got.LibraryID != "lib" {
			t.Errorf("a scan should still show as running, got %+v", got)
		}
		if got.Scanned+got.Total+got.Added+got.Updated+got.Removed+got.Skipped+got.Errors != 0 {
			t.Errorf("counts reached a user with an age limit: %+v", got)
		}
	}
}
