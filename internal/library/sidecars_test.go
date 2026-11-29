package library

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

func writeFileAt(t *testing.T, path, body string, mtime time.Time) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
}

type sidecarScanHarness struct {
	t   *testing.T
	ctx context.Context
	db  *store.Store
	svc *Service
	lib store.Library
}

func newSidecarScanHarness(t *testing.T, kind, root string) *sidecarScanHarness {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibrary(ctx, "Lib", kind, root)
	if err != nil {
		t.Fatal(err)
	}
	return &sidecarScanHarness{t: t, ctx: ctx, db: db, svc: svc, lib: lib}
}

func (h *sidecarScanHarness) scan() ScanStatus {
	h.t.Helper()
	st, err := h.svc.ScanSync(h.ctx, h.lib.ID, false)
	if err != nil {
		h.t.Fatal(err)
	}
	return st
}

func (h *sidecarScanHarness) items() []store.MediaItem {
	h.t.Helper()
	items, _, err := h.svc.ListItems(h.ctx, store.MediaListFilter{LibraryID: h.lib.ID})
	if err != nil {
		h.t.Fatal(err)
	}
	return items
}

func TestIncrementalScanPicksUpSidecarChanges(t *testing.T) {
	root := t.TempDir()
	base := time.Now().Add(-time.Hour).Truncate(time.Second)
	movie := filepath.Join(root, "Some Film (2001)", "Some Film (2001).mkv")
	writeFileAt(t, movie, "video", base)

	h := newSidecarScanHarness(t, "movies", root)
	if st := h.scan(); st.Added != 1 {
		t.Fatalf("first scan: %+v", st)
	}
	first := h.items()[0]
	if first.SidecarSig == "" {
		t.Fatal("first scan did not record a sidecar signature")
	}

	if st := h.scan(); st.Skipped != 1 || st.Updated != 0 || st.Scanned != 1 || st.Total != 1 {
		t.Fatalf("unchanged rescan: %+v", st)
	}

	nfo := filepath.Join(filepath.Dir(movie), "Some Film (2001).nfo")
	writeFileAt(t, nfo, `<movie><title>Proper Title</title><plot>From the nfo.</plot></movie>`, base.Add(time.Minute))
	if st := h.scan(); st.Updated != 1 || st.Skipped != 0 || st.Scanned != 1 {
		t.Fatalf("scan after adding .nfo: %+v", st)
	}
	got := h.items()[0]
	if got.Title != "Proper Title" || got.Overview != "From the nfo." {
		t.Fatalf(".nfo not applied: title=%q overview=%q", got.Title, got.Overview)
	}
	if got.SidecarSig == first.SidecarSig {
		t.Fatal("signature did not change")
	}
	if st := h.scan(); st.Skipped != 1 || st.Updated != 0 {
		t.Fatalf("rescan after .nfo: %+v", st)
	}

	writeFileAt(t, nfo, `<movie><title>Edited Title</title></movie>`, base.Add(2*time.Minute))
	if st := h.scan(); st.Updated != 1 {
		t.Fatalf("scan after editing .nfo: %+v", st)
	}
	if got := h.items()[0]; got.Title != "Edited Title" {
		t.Fatalf("edited .nfo not applied: %q", got.Title)
	}

	writeFileAt(t, filepath.Join(filepath.Dir(movie), "Some Film (2001).en.srt"), "1\n00:00:01,000 --> 00:00:02,000\nHi\n", base)
	if st := h.scan(); st.Updated != 1 {
		t.Fatalf("scan after adding subtitle: %+v", st)
	}
	if got := h.items()[0]; !strings.Contains(got.SubtitlesJSON, "Some Film (2001).en.srt") {
		t.Fatalf("subtitle not discovered: %s", got.SubtitlesJSON)
	}

	// A subtitle for another file in the same folder is not this item's sidecar.
	writeFileAt(t, filepath.Join(filepath.Dir(movie), "Other.srt"), "x", base)
	if st := h.scan(); st.Skipped != 1 || st.Updated != 0 {
		t.Fatalf("scan after unrelated subtitle: %+v", st)
	}

	if err := os.Remove(nfo); err != nil {
		t.Fatal(err)
	}
	if st := h.scan(); st.Updated != 1 {
		t.Fatalf("scan after removing .nfo: %+v", st)
	}
}

func TestShowNFOChangeReprocessesEpisodes(t *testing.T) {
	root := t.TempDir()
	base := time.Now().Add(-time.Hour).Truncate(time.Second)
	show := filepath.Join(root, "Some Show")
	for _, ep := range []string{"Some Show - S01E01.mkv", "Some Show - S01E02.mkv"} {
		writeFileAt(t, filepath.Join(show, "Season 01", ep), "video", base)
	}
	writeFileAt(t, filepath.Join(root, "Other Show", "Season 01", "Other Show - S01E01.mkv"), "video", base)

	h := newSidecarScanHarness(t, "shows", root)
	if st := h.scan(); st.Added != 3 {
		t.Fatalf("first scan: %+v", st)
	}
	writeFileAt(t, filepath.Join(show, "tvshow.nfo"), `<tvshow><title>Some Show</title><plot>Show plot.</plot></tvshow>`, base.Add(time.Minute))
	if st := h.scan(); st.Updated != 2 || st.Skipped != 1 {
		t.Fatalf("scan after tvshow.nfo: %+v", st)
	}
	writeFileAt(t, filepath.Join(show, "poster.jpg"), "img", base.Add(time.Minute))
	if st := h.scan(); st.Updated != 2 || st.Skipped != 1 {
		t.Fatalf("scan after show poster: %+v", st)
	}
}

func TestScanRecordsMissingSidecarSignatureWithoutReprocessing(t *testing.T) {
	root := t.TempDir()
	base := time.Now().Add(-time.Hour).Truncate(time.Second)
	movie := filepath.Join(root, "Film (1999).mkv")
	writeFileAt(t, movie, "video", base)
	writeFileAt(t, filepath.Join(root, "Film (1999).nfo"), `<movie><title>Film</title></movie>`, base)

	h := newSidecarScanHarness(t, "movies", root)
	h.scan()
	item := h.items()[0]
	want := item.SidecarSig
	// Simulate an item indexed before sidecar signatures existed.
	if err := h.db.SetSidecarSignatures(h.ctx, map[string]string{item.ID: ""}); err != nil {
		t.Fatal(err)
	}
	if st := h.scan(); st.Skipped != 1 || st.Updated != 0 {
		t.Fatalf("scan with missing signature re-processed: %+v", st)
	}
	if got := h.items()[0]; got.SidecarSig != want || !got.UpdatedAt.Equal(item.UpdatedAt) {
		t.Fatalf("signature not recorded quietly: sig=%q updated_at %v -> %v", got.SidecarSig, item.UpdatedAt, got.UpdatedAt)
	}
}

func TestRefreshItemRecordsSidecarSignature(t *testing.T) {
	root := t.TempDir()
	base := time.Now().Add(-time.Hour).Truncate(time.Second)
	movie := filepath.Join(root, "Film (1999).mkv")
	writeFileAt(t, movie, "video", base)

	h := newSidecarScanHarness(t, "movies", root)
	h.scan()
	writeFileAt(t, filepath.Join(root, "Film (1999).nfo"), `<movie><title>Film</title></movie>`, base.Add(time.Minute))
	if _, err := h.svc.RefreshItem(h.ctx, h.items()[0].ID, "", nil); err != nil {
		t.Fatal(err)
	}
	// The refresh already saw the new .nfo, so the next scan has nothing to do.
	if st := h.scan(); st.Skipped != 1 || st.Updated != 0 {
		t.Fatalf("scan after refresh: %+v", st)
	}
}
