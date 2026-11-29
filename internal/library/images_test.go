package library

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

func testPNG(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 4, 6))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestItemCastAndImageLocks(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "Home Movie (2019).mkv"), []byte("v"), 0o644); err != nil {
		t.Fatal(err)
	}
	// An NFO supplies a cast member with a TMDB headshot.
	if err := os.WriteFile(filepath.Join(root, "Home Movie (2019).nfo"), []byte(`<movie><title>Home Movie</title>
		<actor><name>Ada Lovelace</name><role>Herself</role><thumb>/ada.jpg</thumb></actor></movie>`), 0o644); err != nil {
		t.Fatal(err)
	}
	svc := NewService(db, noopMatchProber{}, nil)
	svc.SetArtworkDir(filepath.Join(dataDir, "artwork"))
	lib, err := svc.CreateLibrary(ctx, "Movies", "movies", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, _ := svc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	id := items[0].ID
	var nfoCast []metadata.CreditPerson
	_ = json.Unmarshal([]byte(items[0].CastJSON), &nfoCast)

	// Edit the cast: keep Ada (and her photo if the NFO gave one), add a new member.
	cast := []CastEdit{{Name: "Ada Lovelace", Role: "Narrator"}, {Name: "Grace Hopper", Role: "Herself"}, {Name: " "}}
	edited, err := svc.UpdateItemMetadata(ctx, id, MetadataEdit{Cast: &cast})
	if err != nil {
		t.Fatal(err)
	}
	var got []metadata.CreditPerson
	_ = json.Unmarshal([]byte(edited.CastJSON), &got)
	if len(got) != 2 || got[0].Name != "Ada Lovelace" || got[0].Role != "Narrator" || got[1].Name != "Grace Hopper" || got[1].ProfilePath != "" {
		t.Fatalf("cast = %+v", got)
	}
	if len(nfoCast) > 0 && nfoCast[0].ProfilePath != "" && got[0].ProfilePath != nfoCast[0].ProfilePath {
		t.Fatalf("headshot lost: nfo %+v, edited %+v", nfoCast, got)
	}

	// Upload a poster: stored under artwork/custom and locked.
	withPoster, err := svc.UploadItemImage(ctx, id, FieldPoster, testPNG(t))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(withPoster.PosterPath, filepath.Join(dataDir, "artwork", "custom")) || !hasLock(withPoster.LockedFields, FieldPoster) {
		t.Fatalf("upload: %q %v", withPoster.PosterPath, withPoster.LockedFields)
	}
	if _, err := svc.UploadItemImage(ctx, id, FieldPoster, []byte("not an image")); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("bad upload err = %v", err)
	}
	if _, err := svc.UploadItemImage(ctx, id, "logo", testPNG(t)); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("bad kind err = %v", err)
	}

	// A metadata edit with its own lock list neither drops nor adds image locks.
	after, err := svc.UpdateItemMetadata(ctx, id, MetadataEdit{LockedFields: &[]string{FieldCast, FieldBackdrop}})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(after.LockedFields, []string{FieldCast, FieldPoster}) {
		t.Fatalf("locks after metadata edit = %v", after.LockedFields)
	}

	// Force re-scans keep the locked cast and poster.
	if _, err := svc.ScanSync(ctx, lib.ID, true); err != nil {
		t.Fatal(err)
	}
	rescanned, _ := svc.GetItem(ctx, id)
	if rescanned.PosterPath != withPoster.PosterPath || rescanned.CastJSON != edited.CastJSON {
		t.Fatalf("force scan replaced locked art/cast: %+v", rescanned)
	}

	// Reset unlocks the poster and lets the scan's own artwork (none here) take over.
	reset, err := svc.ResetItemImage(ctx, id, FieldPoster)
	if err != nil {
		t.Fatal(err)
	}
	if reset.PosterPath != "" || hasLock(reset.LockedFields, FieldPoster) {
		t.Fatalf("reset: %q %v", reset.PosterPath, reset.LockedFields)
	}
	// Without TMDB there is nothing to choose from, and choosing says so.
	if opts, err := svc.ListItemImages(ctx, id); err != nil || opts.Configured || len(opts.Candidates) != 0 {
		t.Fatalf("images without TMDB: %+v %v", opts, err)
	}
	if _, err := svc.ChooseItemImage(ctx, id, FieldPoster, "/x.jpg"); !errors.Is(err, ErrImagesUnavailable) {
		t.Fatalf("choose without TMDB err = %v", err)
	}
}

func TestSeriesCastAndImages(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	root := t.TempDir()
	for _, n := range []string{"Re Zero - S01E01.mkv", "Re-Zero - S01E02.mkv"} {
		_ = os.WriteFile(filepath.Join(root, n), []byte(n), 0o644)
	}
	svc := NewService(db, noopMatchProber{}, nil)
	svc.SetArtworkDir(filepath.Join(dataDir, "artwork"))
	lib, _ := svc.CreateLibrary(ctx, "Shows", "shows", root)
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	list, _ := svc.ListSeries(ctx, lib.ID, "", "", nil, false)
	title := list[0].Title

	cast := []CastEdit{{Name: "Yusuke Kobayashi", Role: "Subaru"}}
	o, _, err := svc.UpdateSeriesMetadata(ctx, lib.ID, title, SeriesMetadataEdit{Cast: &cast})
	if err != nil || !reflect.DeepEqual(o.LockedFields, []string{FieldCast}) || !strings.Contains(o.CastJSON, "Subaru") {
		t.Fatalf("series cast: %+v %v", o, err)
	}

	o, err = svc.UploadSeriesImage(ctx, lib.ID, title, FieldBackdrop, testPNG(t))
	if err != nil || o.BackdropPath == "" || !o.Locked(FieldBackdrop) {
		t.Fatalf("series upload: %+v %v", o, err)
	}
	list, _ = svc.ListSeries(ctx, lib.ID, "", "", nil, false)
	if len(list) != 1 || list[0].BackdropOverrideID != o.ID || list[0].PosterOverrideID != "" || list[0].ArtVersion == 0 {
		t.Fatalf("series summary art: %+v", list)
	}
	// Metadata edits with their own lock list keep the image lock.
	if o, _, err = svc.UpdateSeriesMetadata(ctx, lib.ID, title, SeriesMetadataEdit{LockedFields: &[]string{}}); err != nil || !reflect.DeepEqual(o.LockedFields, []string{FieldBackdrop}) {
		t.Fatalf("locks after series edit: %+v %v", o.LockedFields, err)
	}
	// Force re-scan: the override and its art stay attached.
	if _, err := svc.ScanSync(ctx, lib.ID, true); err != nil {
		t.Fatal(err)
	}
	if got, ok, _ := svc.GetSeriesOverride(ctx, lib.ID, title); !ok || got.BackdropPath != o.BackdropPath {
		t.Fatalf("after force scan: %+v %v", got, ok)
	}
	// Resetting the only lock removes the override.
	if _, err := svc.ResetSeriesImage(ctx, lib.ID, title, FieldBackdrop); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := svc.GetSeriesOverride(ctx, lib.ID, title); ok {
		t.Fatal("override should be gone")
	}
}

// photoFinderEnricher is a matching enricher that also finds cast headshots.
type photoFinderEnricher struct {
	stubMatchingEnricher
	calls [][]string
	media []string
}

func (e *photoFinderEnricher) FindPersonPhotos(_ context.Context, names []string, mediaType, tmdbID string) (map[string]string, error) {
	e.calls = append(e.calls, append([]string(nil), names...))
	e.media = append(e.media, mediaType+":"+tmdbID)
	out := map[string]string{}
	for _, n := range names {
		if n == "Grace Hopper" || n == "Yusuke Kobayashi" {
			out[n] = "/" + strings.ToLower(strings.ReplaceAll(n, " ", "")) + ".jpg"
		}
	}
	return out, nil
}

func TestCastEditFindsHeadshots(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	movies, shows := t.TempDir(), t.TempDir()
	_ = os.WriteFile(filepath.Join(movies, "Film (2020).mkv"), []byte("v"), 0o644)
	_ = os.WriteFile(filepath.Join(shows, "Re Zero - S01E01.mkv"), []byte("v"), 0o644)
	finder := &photoFinderEnricher{}
	svc := NewService(db, noopMatchProber{}, nil)
	svc.SetEnricher(finder)
	mLib, _ := svc.CreateLibrary(ctx, "Movies", "movies", movies)
	sLib, _ := svc.CreateLibrary(ctx, "Shows", "anime", shows)
	for _, id := range []string{mLib.ID, sLib.ID} {
		if _, err := svc.ScanSync(ctx, id, false); err != nil {
			t.Fatal(err)
		}
	}
	items, _, _ := svc.ListItems(ctx, store.MediaListFilter{LibraryID: mLib.ID})
	movie := items[0]

	cast := []CastEdit{{Name: "Grace Hopper"}, {Name: "Grandma Ruth", Role: "Herself"}}
	edited, err := svc.UpdateItemMetadata(ctx, movie.ID, MetadataEdit{Cast: &cast})
	if err != nil {
		t.Fatal(err)
	}
	var got []metadata.CreditPerson
	_ = json.Unmarshal([]byte(edited.CastJSON), &got)
	if got[0].ProfilePath != "/gracehopper.jpg" || got[1].ProfilePath != "" {
		t.Fatalf("cast photos = %+v", got)
	}
	if finder.media[0] != "movie:"+movie.TMDBID {
		t.Fatalf("lookup used %q, want the movie's TMDB ID %q", finder.media[0], movie.TMDBID)
	}
	// Saving again only looks up the member still without a photo.
	if _, err := svc.UpdateItemMetadata(ctx, movie.ID, MetadataEdit{Cast: &cast}); err != nil {
		t.Fatal(err)
	}
	if last := finder.calls[len(finder.calls)-1]; len(last) != 1 || last[0] != "Grandma Ruth" {
		t.Fatalf("second lookup = %v", last)
	}

	// Series (in an anime library): a found headshot is stored on the override and served even
	// though no episode lists that person.
	list, _ := svc.ListSeries(ctx, sLib.ID, "", "", nil, false)
	sCast := []CastEdit{{Name: "Yusuke Kobayashi", Role: "Subaru"}}
	o, _, err := svc.UpdateSeriesMetadata(ctx, sLib.ID, list[0].Title, SeriesMetadataEdit{Cast: &sCast})
	if err != nil || !strings.Contains(o.CastJSON, "/yusukekobayashi.jpg") {
		t.Fatalf("series cast: %s %v", o.CastJSON, err)
	}
	if !strings.HasPrefix(finder.media[len(finder.media)-1], "tv:") {
		t.Fatalf("series lookup media = %v", finder.media)
	}
	if ok, err := db.HasIndexedPersonPhoto(ctx, "yusukekobayashi.jpg"); err != nil || !ok {
		t.Fatalf("override photo not indexed: %v %v", ok, err)
	}
}
