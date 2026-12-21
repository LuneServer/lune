package store

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
)

// openLetterLibrary holds films whose titles cover every way Lune sorts a name.
func openLetterLibrary(t *testing.T) *Store {
	t.Helper()
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { s.Close() })
	if err := s.CreateLibrary(ctx, Library{ID: "lib", Name: "Movies", Kind: "movies", RootPath: "/media/movies"}); err != nil {
		t.Fatal(err)
	}
	if err := s.CreateUser(ctx, User{ID: "u", Username: "viewer", PasswordHash: "hash", Role: "member", AllLibraries: true}); err != nil {
		t.Fatal(err)
	}
	film := func(id, title, sortTitle, genre string) MediaItem {
		return MediaItem{
			ID: id, LibraryID: "lib", Kind: "movie", Title: title, SortTitle: sortTitle,
			FilePath: "/media/movies/" + id + ".mkv", DurationMS: 6_000_000, GenresJSON: `["` + genre + `"]`,
		}
	}
	matrix4K := film("matrix-4k", "The Matrix", "Matrix", "Action")
	matrix4K.VideoWidth, matrix4K.VideoHeight, matrix4K.VersionGroupKey = 3840, 2160, "movie:tmdb:603"
	matrixHD := film("matrix-hd", "The Matrix", "Matrix", "Action")
	matrixHD.VideoWidth, matrixHD.VideoHeight, matrixHD.VersionGroupKey = 1920, 1080, "movie:tmdb:603"
	season, episode := 1, 1
	stray := film("stray", "Pilot", "Mislaid Show", "Drama")
	stray.Kind, stray.SeriesTitle, stray.SeasonNumber, stray.EpisodeNumber = "episode", "Mislaid Show", &season, &episode
	if err := s.UpsertMediaItemsBatch(ctx, []MediaItem{
		film("zodiac", "Zodiac", "Zodiac", "Drama"),
		film("elan", "Élan", "Élan", "Drama"),
		film("seven", "7 Days", "7 Days", "Drama"),
		film("rec", "[REC]", "[REC]", "Horror"),
		film("alien", "alien", "alien", "Horror"),
		film("apt", "An Apt Pupil", "Apt Pupil", "Drama"),
		film("ikiru", "生きる", "生きる", "Drama"),
		film("eve", "Eve", "Eve", "Horror"),
		matrix4K, matrixHD, stray,
	}); err != nil {
		t.Fatal(err)
	}
	return s
}

func letterString(letters []TitleLetter) string {
	out := ""
	for _, l := range letters {
		out += fmt.Sprintf("%s:%d+%d ", l.Letter, l.Offset, l.Count)
	}
	return out
}

func TestMediaItemLettersMatchTheList(t *testing.T) {
	ctx := context.Background()
	s := openLetterLibrary(t)
	for _, id := range []string{"matrix-hd", "ikiru"} {
		if err := s.AddUserMediaMark(ctx, "u", id, "favorite"); err != nil {
			t.Fatal(err)
		}
	}

	cases := []struct {
		name   string
		filter MediaListFilter
		want   string
	}{
		// Leading articles are dropped, digits and "[" come before A, and accented letters and
		// other scripts after Z. Two versions of one film are one title.
		{"whole library", MediaListFilter{Standalone: true}, "#:0+2 A:2+2 E:4+1 M:5+1 Z:6+1 other:7+2 "},
		{"explicit title sort", MediaListFilter{Standalone: true, Sort: "title"}, "#:0+2 A:2+2 E:4+1 M:5+1 Z:6+1 other:7+2 "},
		{"with episodes", MediaListFilter{}, "#:0+2 A:2+2 E:4+1 M:5+2 Z:7+1 other:8+2 "},
		{"genre", MediaListFilter{Genre: "Horror"}, "#:0+1 A:1+1 E:2+1 "},
		{"favourites, in any version", MediaListFilter{Favorite: true, UserID: "u"}, "M:0+1 other:1+1 "},
		{"nothing matches", MediaListFilter{Genre: "Western"}, ""},
		{"no access", MediaListFilter{RestrictLibraries: true}, ""},
		{"not sorted by title", MediaListFilter{Sort: "recent"}, ""},
		{"search ranks by relevance", MediaListFilter{Query: "alien"}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := tc.filter
			f.LibraryID = "lib"
			letters, err := s.MediaItemLetters(ctx, f)
			if err != nil {
				t.Fatal(err)
			}
			if got := letterString(letters); got != tc.want {
				t.Fatalf("letters = %q, want %q", got, tc.want)
			}
			// Every offset opens the list at a title of that letter, and the counts add up.
			count := 0
			for _, l := range letters {
				f.Limit, f.Offset = 1, l.Offset
				items, total, err := s.ListMediaItems(ctx, f)
				if err != nil {
					t.Fatal(err)
				}
				if len(items) != 1 || titleLetter(items[0].SortTitle) != l.Letter {
					t.Fatalf("offset %d for %s lists %+v", l.Offset, l.Letter, items)
				}
				if count += l.Count; count > total {
					t.Fatalf("letters count %d titles, the list has %d", count, total)
				}
			}
		})
	}
}

func TestTitleLettersFollowNocaseOrder(t *testing.T) {
	// The order ListSeries returns: articles are kept in series titles.
	got := letterString(TitleLetters([]string{"", "'Allo 'Allo!", "24", "[scrubs]", "_x", "bluey", "Bones", "The Bear", "the Wire", "~", "Über"}))
	if want := "#:0+5 B:5+2 T:7+2 other:9+2 "; got != want {
		t.Fatalf("letters = %q, want %q", got, want)
	}
}

func TestListSeriesFavoriteFilter(t *testing.T) {
	ctx := context.Background()
	s := openLetterLibrary(t)
	f := SeriesListFilter{LibraryID: "lib", UserID: "u", Favorite: true}
	if list, err := s.ListSeriesFiltered(ctx, f); err != nil || len(list) != 0 {
		t.Fatalf("no favourites yet: %+v, %v", list, err)
	}
	if err := s.AddUserMediaMark(ctx, "u", "stray", "favorite"); err != nil {
		t.Fatal(err)
	}
	if list, err := s.ListSeriesFiltered(ctx, f); err != nil || len(list) != 1 || list[0].Title != "Mislaid Show" {
		t.Fatalf("favourite series: %+v, %v", list, err)
	}
}
