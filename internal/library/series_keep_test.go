package library

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

// seriesKeepFixture is a one-series library whose episodes give every editable field a value.
func seriesKeepFixture(t *testing.T) (*Service, string, func() SeriesShown) {
	t.Helper()
	ctx := context.Background()
	db, err := store.Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	root := t.TempDir()
	for _, n := range []string{"Andor - S01E01.mkv", "Andor - S01E02.mkv"} {
		if err := os.WriteFile(filepath.Join(root, n), []byte(n), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewService(db, noopMatchProber{}, nil)
	lib, err := svc.CreateLibrary(ctx, "Shows", "shows", root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	eps, err := db.ListSeriesEpisodes(ctx, lib.ID, "Andor", "", nil, false)
	if err != nil || len(eps) != 2 {
		t.Fatalf("episodes: %d %v", len(eps), err)
	}
	it, year := eps[1].Item, 2022
	it.OriginalTitle, it.Year, it.Overview, it.Tagline = "Andor (original)", &year, "A thief joins a rebellion.", "It begins."
	it.Rating, it.ContentRating = 8.2, "TV-14"
	it.GenresJSON, it.StudiosJSON = `["Drama"]`, `["Lucasfilm"]`
	it.CastJSON = `[{"name":"Diego Luna","role":"Cassian","department":"cast","profile_path":"/dl.jpg"}]`
	if err := db.UpsertMediaItem(ctx, it); err != nil {
		t.Fatal(err)
	}
	// What a viewer sees: the episode values with the locked ones laid over them.
	seen := func() SeriesShown {
		t.Helper()
		eps, err := db.ListSeriesEpisodes(ctx, lib.ID, "Andor", "", nil, false)
		if err != nil {
			t.Fatal(err)
		}
		v := svc.ShownSeriesFields(ctx, eps)
		o, ok, err := svc.GetSeriesOverride(ctx, lib.ID, "Andor")
		if err != nil {
			t.Fatal(err)
		}
		if ok {
			overlayLocked(&v, o)
		}
		return v
	}
	return svc, lib.ID, seen
}

func overlayLocked(v *SeriesShown, o store.SeriesOverride) {
	for field, set := range map[string]func(){
		FieldOriginalTitle: func() { v.OriginalTitle = o.OriginalTitle },
		FieldYear:          func() { v.Year = o.Year },
		FieldOverview:      func() { v.Overview = o.Overview },
		FieldTagline:       func() { v.Tagline = o.Tagline },
		FieldRating:        func() { v.Rating = o.Rating },
		FieldContentRating: func() { v.ContentRating = o.ContentRating },
		FieldGenres:        func() { v.GenresJSON = o.GenresJSON },
		FieldStudios:       func() { v.StudiosJSON = o.StudiosJSON },
		FieldCast:          func() { v.CastJSON = o.CastJSON },
	} {
		if o.Locked(field) {
			set()
		}
	}
}

// keepableSeriesFields are the lockable fields a metadata edit can lock without a value; the
// images are locked only by choosing one.
func keepableSeriesFields() []string {
	var out []string
	for _, f := range SeriesLockableFields {
		if !hasLock(imageLockFields, f) {
			out = append(out, f)
		}
	}
	return out
}

func TestSeriesKeepWithoutAValueKeepsWhatIsShown(t *testing.T) {
	for _, field := range keepableSeriesFields() {
		t.Run(field, func(t *testing.T) {
			ctx := context.Background()
			svc, lib, seen := seriesKeepFixture(t)
			before := seen()
			o, title, err := svc.UpdateSeriesMetadata(ctx, lib, "Andor", SeriesMetadataEdit{LockedFields: &[]string{field}})
			if err != nil {
				t.Fatal(err)
			}
			if title != "Andor" || !reflect.DeepEqual(o.LockedFields, []string{field}) {
				t.Fatalf("title %q, locks %v", title, o.LockedFields)
			}
			if after := seen(); !reflect.DeepEqual(after, before) {
				t.Fatalf("keeping %s changed what is shown:\n got %+v\nwant %+v", field, after, before)
			}
			// The value is stored, not just derived again.
			if field == FieldTitle {
				if o.Title != "Andor" {
					t.Fatalf("title = %q", o.Title)
				}
				return
			}
			var stored SeriesShown
			overlayLocked(&stored, o)
			if reflect.DeepEqual(stored, SeriesShown{}) {
				t.Fatalf("%s was locked blank: %+v", field, o)
			}
		})
	}
}

func TestSeriesFieldEmptiedOnPurposeStaysEmpty(t *testing.T) {
	ctx := context.Background()
	empty, zero, zeroRating := "", 0, 0.0
	for field, edit := range map[string]SeriesMetadataEdit{
		FieldOriginalTitle: {OriginalTitle: &empty},
		FieldYear:          {Year: &zero},
		FieldOverview:      {Overview: &empty},
		FieldTagline:       {Tagline: &empty},
		FieldRating:        {Rating: &zeroRating},
		FieldContentRating: {ContentRating: &empty},
		FieldGenres:        {Genres: &[]string{}},
		FieldStudios:       {Studios: &[]string{}},
		FieldCast:          {Cast: &[]CastEdit{}},
	} {
		t.Run(field, func(t *testing.T) {
			svc, lib, seen := seriesKeepFixture(t)
			want := seen()
			overlayLocked(&want, store.SeriesOverride{
				LockedFields: []string{field}, GenresJSON: "[]", StudiosJSON: "[]", CastJSON: "[]",
			})
			edit.LockedFields = &[]string{field}
			if _, _, err := svc.UpdateSeriesMetadata(ctx, lib, "Andor", edit); err != nil {
				t.Fatal(err)
			}
			if got := seen(); !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v\nwant %+v", got, want)
			}
			// Keeping another field later doesn't fill the emptied one in again.
			if _, _, err := svc.UpdateSeriesMetadata(ctx, lib, "Andor", SeriesMetadataEdit{LockedFields: &[]string{field, FieldTitle}}); err != nil {
				t.Fatal(err)
			}
			if got := seen(); !reflect.DeepEqual(got, want) {
				t.Fatalf("after another lock: got %+v\nwant %+v", got, want)
			}
		})
	}
}

// Releasing and keeping again must use what is shown then, not the value of the earlier lock.
// It is also how a field blanked by a server that locked without a value is put right.
func TestSeriesKeepAgainAfterReleaseUsesWhatIsShown(t *testing.T) {
	ctx := context.Background()
	svc, lib, seen := seriesKeepFixture(t)
	want := seen()
	empty := ""
	steps := []SeriesMetadataEdit{
		{Tagline: strPtr("Mine"), Overview: &empty},
		{LockedFields: &[]string{FieldTagline}},
		{LockedFields: &[]string{FieldTitle}},
		{LockedFields: &[]string{FieldTagline, FieldOverview}},
	}
	for _, e := range steps {
		if _, _, err := svc.UpdateSeriesMetadata(ctx, lib, "Andor", e); err != nil {
			t.Fatal(err)
		}
	}
	if got := seen(); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

func TestSeriesImageLocksNeedAnImage(t *testing.T) {
	svc, lib, _ := seriesKeepFixture(t)
	o, _, err := svc.UpdateSeriesMetadata(context.Background(), lib, "Andor", SeriesMetadataEdit{
		LockedFields: &[]string{FieldTagline, FieldPoster, FieldBackdrop},
	})
	if err != nil || !reflect.DeepEqual(o.LockedFields, []string{FieldTagline}) {
		t.Fatalf("locks %v, err %v", o.LockedFields, err)
	}
}
