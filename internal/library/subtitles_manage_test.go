package library

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestSafeSubtitleFileName(t *testing.T) {
	for _, ok := range []string{"Movie.srt", "Movie.en.forced.vtt", "Show S01E01.fr.sdh.2.ass"} {
		if got, valid := safeSubtitleFileName(ok); !valid || got != ok {
			t.Errorf("safeSubtitleFileName(%q) = %q, %v; want accepted", ok, got, valid)
		}
	}
	for _, bad := range []string{"", ".", "..", "../x.srt", "a/b.srt", `a\b.srt`, "/etc/passwd", ".hidden.srt", "sub/../../x.srt"} {
		if _, valid := safeSubtitleFileName(bad); valid {
			t.Errorf("safeSubtitleFileName(%q) accepted; want rejected", bad)
		}
	}
}

func TestNormalizeSubtitleFormatRejectsPathLikeInput(t *testing.T) {
	for _, in := range []string{"../../etc/passwd", "srt/../x", "srt\x00", "s/rt", ".."} {
		if _, err := NormalizeSubtitleFormat(in); !errors.Is(err, ErrInvalidSubtitle) {
			t.Errorf("NormalizeSubtitleFormat(%q) err = %v; want ErrInvalidSubtitle", in, err)
		}
	}
	if got, err := NormalizeSubtitleFormat(" .SRT "); err != nil || got != "srt" {
		t.Fatalf("NormalizeSubtitleFormat(.SRT) = %q, %v", got, err)
	}
}

func TestWriteFileAtomicRejectsTraversal(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(filepath.Dir(dir), "escaped.srt")
	for _, name := range []string{"../escaped.srt", "../../escaped.srt", outside} {
		if _, err := writeFileAtomic(dir, name, []byte("1\n")); !errors.Is(err, ErrInvalidSubtitle) {
			t.Errorf("writeFileAtomic(%q) err = %v; want ErrInvalidSubtitle", name, err)
		}
	}
	if _, err := os.Stat(outside); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("file escaped the subtitle directory: %v", err)
	}
}

func TestSidecarSubtitleSaveAndDeleteStayInsideItemDirs(t *testing.T) {
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	root := t.TempDir()
	movieDir := filepath.Join(root, "Heat (1995)")
	if err := os.MkdirAll(movieDir, 0o755); err != nil {
		t.Fatal(err)
	}
	mediaPath := filepath.Join(movieDir, "Heat (1995).mkv")
	if err := os.WriteFile(mediaPath, []byte("video"), 0o644); err != nil {
		t.Fatal(err)
	}

	svc := NewService(db, fixedDurationProber{durationMS: 600000}, nil)
	svc.SetSubtitlesDir(filepath.Join(t.TempDir(), "subtitles"))
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, err := db.ListMediaItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 movie, got %d, err=%v", len(items), err)
	}
	item := items[0]

	payload := []byte("1\n00:00:01,000 --> 00:00:02,000\nHello\n")

	// A format taken from a hostile upload filename must not reach the file system.
	if _, _, err := svc.SaveSidecarSubtitle(ctx, item.ID, "../../../escape", "en", false, false, payload); !errors.Is(err, ErrInvalidSubtitle) {
		t.Fatalf("SaveSidecarSubtitle with traversal format: err = %v; want ErrInvalidSubtitle", err)
	}

	_, track, err := svc.SaveSidecarSubtitle(ctx, item.ID, "srt", "en", false, false, payload)
	if err != nil {
		t.Fatalf("SaveSidecarSubtitle: %v", err)
	}
	if want := filepath.Join(movieDir, "Heat (1995).en.srt"); track.Path != want {
		t.Fatalf("saved subtitle path = %q; want %q", track.Path, want)
	}

	// A tampered subtitles_json pointing outside the item's directories must be refused.
	victim := filepath.Join(root, "victim.srt")
	if err := os.WriteFile(victim, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	tampered, _ := json.Marshal([]SubtitleTrack{{Index: 7, Path: filepath.Join(movieDir, "..", "victim.srt"), Format: "srt"}})
	if err := db.UpdateMediaItemSubtitles(ctx, item.ID, string(tampered), ""); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.DeleteSidecarSubtitle(ctx, item.ID, 7, ""); !errors.Is(err, ErrInvalidSubtitle) {
		t.Fatalf("DeleteSidecarSubtitle outside item dir: err = %v; want ErrInvalidSubtitle", err)
	}
	if _, err := os.Stat(victim); err != nil {
		t.Fatalf("file outside the item directory was removed: %v", err)
	}
}
