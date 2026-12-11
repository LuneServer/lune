package store

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestTokenizeSearchText(t *testing.T) {
	cases := map[string][]string{
		"Amélie":                     {"amelie"},
		"Schindler's List":           {"schindlers", "list"},
		"Spider-Man: No Way Home":    {"spider", "man", "no", "way", "home"},
		"S.W.A.T.":                   {"swat"},
		"L.A. Confidential":          {"la", "confidential"},
		"Fast & Furious":             {"fast", "and", "furious"},
		"Straße":                     {"strasse"},
		"Pokémon: Detective Pikachu": {"pokemon", "detective", "pikachu"},
		"Mr. Robot":                  {"mr", "robot"},
		"  ":                         nil,
	}
	for in, want := range cases {
		if got := tokenizeSearchText(in); !reflect.DeepEqual(got, want) {
			t.Errorf("tokenizeSearchText(%q) = %#v, want %#v", in, got, want)
		}
	}
}

func TestParseSearchQuery(t *testing.T) {
	cases := []struct {
		in              string
		tokens          []string
		season, episode int
		year            int // index, -1 none
	}{
		{"Breaking Bad S02E03", []string{"breaking", "bad"}, 2, 3, -1},
		{"breaking bad 2x03", []string{"breaking", "bad"}, 2, 3, -1},
		{"Breaking Bad season 2 episode 3", []string{"breaking", "bad"}, 2, 3, -1},
		{"dark season 2", []string{"dark"}, 2, -1, -1},
		{"dark s2", []string{"dark"}, 2, -1, -1},
		{"s2", []string{"s2"}, -1, -1, -1},
		{"dune 2021", []string{"dune", "2021"}, -1, -1, 1},
		{"1917", []string{"1917"}, -1, -1, -1},
		{"star wars episode 1", []string{"star", "wars", "episode", "1"}, -1, -1, -1},
	}
	for _, c := range cases {
		q := parseSearchQuery(c.in)
		if !reflect.DeepEqual(q.Tokens, c.tokens) || q.Season != c.season || q.Episode != c.episode || q.YearIndex != c.year {
			t.Errorf("parseSearchQuery(%q) = tokens %#v S%d E%d year@%d", c.in, q.Tokens, q.Season, q.Episode, q.YearIndex)
		}
	}
	if q := parseSearchQuery("the lord of the rings"); !reflect.DeepEqual(q.Required, []bool{false, true, false, false, true}) {
		t.Errorf("stopwords: required = %v", q.Required)
	}
	if q := parseSearchQuery("the"); !reflect.DeepEqual(q.Required, []bool{true}) {
		t.Errorf("all-stopword query should require its words: %v", q.Required)
	}
}

func TestEditDistanceWithin(t *testing.T) {
	cases := []struct {
		a, b string
		max  int
		want int
	}{
		{"interstellar", "intersteller", 2, 1},
		{"godfather", "godfahter", 2, 1}, // transposition
		{"dark", "park", 1, 1},
		{"alien", "predator", 2, 3},
	}
	for _, c := range cases {
		if got := editDistanceWithin([]rune(c.a), []rune(c.b), c.max); got != c.want {
			t.Errorf("editDistanceWithin(%q,%q,%d) = %d, want %d", c.a, c.b, c.max, got, c.want)
		}
	}
}

type searchFixture struct {
	t   *testing.T
	s   *Store
	ctx context.Context
	n   int
}

func intp(v int) *int { return &v }

func (f *searchFixture) movie(id, title string, year int, opts ...func(*MediaItem)) {
	f.t.Helper()
	f.n++
	it := MediaItem{
		ID: id, LibraryID: "lib-movies", Kind: "movie", Title: title, SortTitle: title,
		FilePath: fmt.Sprintf("/media/movies/%d.mkv", f.n),
	}
	if year > 0 {
		it.Year = intp(year)
	}
	for _, o := range opts {
		o(&it)
	}
	if err := f.s.UpsertMediaItem(f.ctx, it); err != nil {
		f.t.Fatalf("upsert %s: %v", id, err)
	}
}

func (f *searchFixture) episode(id, series string, season, episode int, title string, opts ...func(*MediaItem)) {
	f.t.Helper()
	f.n++
	it := MediaItem{
		ID: id, LibraryID: "lib-shows", Kind: "episode", Title: title, SortTitle: series,
		SeriesTitle: series, SeasonNumber: intp(season), EpisodeNumber: intp(episode),
		FilePath: fmt.Sprintf("/media/shows/%d.mkv", f.n),
	}
	for _, o := range opts {
		o(&it)
	}
	if err := f.s.UpsertMediaItem(f.ctx, it); err != nil {
		f.t.Fatalf("upsert %s: %v", id, err)
	}
}

func withOverview(o string) func(*MediaItem) { return func(m *MediaItem) { m.Overview = o } }
func withCast(json string) func(*MediaItem)  { return func(m *MediaItem) { m.CastJSON = json } }
func withGenres(json string) func(*MediaItem) {
	return func(m *MediaItem) { m.GenresJSON = json }
}
func withVotes(v int) func(*MediaItem)       { return func(m *MediaItem) { m.RatingVotes = intp(v) } }
func withOriginal(o string) func(*MediaItem) { return func(m *MediaItem) { m.OriginalTitle = o } }
func withDirectors(json string) func(*MediaItem) {
	return func(m *MediaItem) { m.DirectorsJSON = json }
}

func newSearchFixture(t *testing.T) *searchFixture {
	t.Helper()
	s := openTestStore(t)
	ctx := context.Background()
	for _, lib := range []Library{
		{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/media/movies"},
		{ID: "lib-shows", Name: "Shows", Kind: "shows", RootPath: "/media/shows"},
	} {
		if err := s.CreateLibrary(ctx, lib); err != nil {
			t.Fatalf("CreateLibrary: %v", err)
		}
	}
	f := &searchFixture{t: t, s: s, ctx: ctx}

	f.movie("alien", "Alien", 1979, withVotes(15000))
	f.movie("aliens", "Aliens", 1986, withVotes(10000))
	f.movie("alien-covenant", "Alien: Covenant", 2017)
	f.movie("paul", "Paul", 2011, withOverview("Two geeks meet an alien on a road trip."))
	f.movie("spiderman-hc", "Spider-Man: Homecoming", 2017)
	f.movie("spiderman-2002", "Spiderman", 2002)
	f.movie("interstellar", "Interstellar", 2014, withOverview("Explorers travel through a wormhole in space."),
		withCast(`[{"name":"Matthew McConaughey","role":"Cooper"},{"name":"Anne Hathaway"}]`),
		withDirectors(`["Christopher Nolan"]`))
	f.movie("lotr-fotr", "The Lord of the Rings: The Fellowship of the Ring", 2001)
	f.movie("rocky-ii", "Rocky II", 1979)
	f.movie("rocky", "Rocky", 1976)
	f.movie("oceans-eleven", "Ocean's Eleven", 2001)
	f.movie("schindler", "Schindler's List", 1993)
	f.movie("matrix", "The Matrix", 1999)
	f.movie("matrix-reloaded", "The Matrix Reloaded", 2003)
	f.movie("dune-1984", "Dune", 1984)
	f.movie("dune-2021", "Dune", 2021)
	f.movie("blade-runner-2049", "Blade Runner 2049", 2017)
	f.movie("1917", "1917", 2019)
	f.movie("big", "Big", 1988, withCast(`[{"name":"Tom Hanks"}]`))
	f.movie("conjuring", "The Conjuring", 2013, withGenres(`["Horror","Thriller"]`))
	f.movie("park", "Jurassic Park", 1993)
	f.movie("amelie", "Le Fabuleux Destin d'Amélie Poulain", 2001, withOriginal("Amélie"))
	f.movie("swat", "S.W.A.T.", 2003)
	f.movie("godfather", "The Godfather", 1972)

	f.episode("bb-101", "Breaking Bad", 1, 1, "Pilot", withCast(`[{"name":"Bryan Cranston"}]`), withGenres(`["Drama","Crime"]`))
	f.episode("bb-203", "Breaking Bad", 2, 3, "Bit by a Dead Bee")
	f.episode("bb-514", "Breaking Bad", 5, 14, "Ozymandias")
	f.episode("dark-101", "Dark", 1, 1, "Secrets")
	f.episode("office-101", "The Office", 1, 1, "Pilot",
		withOverview("A documentary crew films an alien-free paper company in darkness."))
	f.episode("got-101", "Game of Thrones", 1, 1, "Winter Is Coming", withGenres(`["Sci-Fi & Fantasy","Drama"]`))
	f.episode("himym-101", "How I Met Your Mother", 1, 1, "Pilot")
	return f
}

func (f *searchFixture) items(q string) []string {
	f.t.Helper()
	res, _, err := f.s.ListMediaItems(f.ctx, MediaListFilter{Query: q, Limit: 200})
	if err != nil {
		f.t.Fatalf("ListMediaItems(%q): %v", q, err)
	}
	ids := make([]string, len(res))
	for i, it := range res {
		ids[i] = it.ID
	}
	return ids
}

func (f *searchFixture) series(q string) []string {
	f.t.Helper()
	res, err := f.s.ListSeriesFiltered(f.ctx, SeriesListFilter{Query: q})
	if err != nil {
		f.t.Fatalf("ListSeriesFiltered(%q): %v", q, err)
	}
	out := make([]string, len(res))
	for i, s := range res {
		out[i] = s.Title
	}
	return out
}

func indexOf(list []string, v string) int {
	for i, x := range list {
		if x == v {
			return i
		}
	}
	return -1
}

func TestCatalogSearchRanking(t *testing.T) {
	f := newSearchFixture(t)

	expectFirst := func(q string, want ...string) {
		t.Helper()
		got := f.items(q)
		if len(got) < len(want) || !reflect.DeepEqual(got[:len(want)], want) {
			t.Errorf("items(%q) = %v, want it to start with %v", q, got, want)
		}
	}
	expectFirst("alien", "alien", "aliens", "alien-covenant")
	expectFirst("Alien", "alien")
	expectFirst("spiderman", "spiderman-2002", "spiderman-hc")
	expectFirst("spider man", "spiderman-2002", "spiderman-hc")
	expectFirst("spider-man homecoming", "spiderman-hc")
	expectFirst("intersteller", "interstellar") // typo
	expectFirst("godfahter", "godfather")       // transposition
	expectFirst("lotr", "lotr-fotr")            // acronym
	expectFirst("lord of rings", "lotr-fotr")   // stopwords optional
	expectFirst("rocky 2", "rocky-ii")          // number ↔ Roman numeral
	expectFirst("rocky ii", "rocky-ii")
	expectFirst("oceans 11", "oceans-eleven")
	expectFirst("schindlers list", "schindler")
	expectFirst("schindler", "schindler")
	expectFirst("matrix", "matrix", "matrix-reloaded") // exact title beats longer title
	expectFirst("the matrix 1999", "matrix")
	expectFirst("dune 2021", "dune-2021", "dune-1984")
	expectFirst("dune 1984", "dune-1984", "dune-2021")
	expectFirst("blade runner 2049", "blade-runner-2049")
	expectFirst("1917", "1917")
	expectFirst("amelie", "amelie") // original title, diacritics
	expectFirst("swat", "swat")
	expectFirst("s.w.a.t", "swat")
	expectFirst("hanks", "big")                      // people
	expectFirst("christopher nolan", "interstellar") // directors
	expectFirst("horror", "conjuring")               // genre
	expectFirst("wormhole", "interstellar")          // overview fallback
	expectFirst("breaking bad s02e03", "bb-203")
	expectFirst("breaking bad 5x14", "bb-514")
	expectFirst("ozymandias", "bb-514")
	expectFirst("breaking bad ozymandias", "bb-514")

	// Overview matches rank after title matches, and never via an episode's synopsis.
	got := f.items("alien")
	if i, j := indexOf(got, "paul"), indexOf(got, "alien-covenant"); i < 0 || i < j {
		t.Errorf("items(alien) = %v: overview match paul should follow the title matches", got)
	}
	if indexOf(got, "office-101") >= 0 {
		t.Errorf("items(alien) = %v: episode overviews must not match", got)
	}

	// Short words are not fuzzy: "dark" must not find "Jurassic Park".
	if got := f.items("dark"); indexOf(got, "park") >= 0 {
		t.Errorf("items(dark) = %v: should not typo-match Park", got)
	}
	// A lone first name is not a people search.
	if got := f.items("tom"); indexOf(got, "big") >= 0 {
		t.Errorf("items(tom) = %v: should not list every Tom's films", got)
	}
	// A typed-in prefix still works.
	expectFirst("interst", "interstellar")
	expectFirst("breaking b", "bb-101")

	// Series search: titles, acronyms, cast, genres; never episode synopses.
	expectSeries := func(q string, want ...string) {
		t.Helper()
		got := f.series(q)
		if len(got) < len(want) || !reflect.DeepEqual(got[:len(want)], want) {
			t.Errorf("series(%q) = %v, want it to start with %v", q, got, want)
		}
	}
	expectSeries("office", "The Office")
	expectSeries("got", "Game of Thrones")
	expectSeries("himym", "How I Met Your Mother")
	expectSeries("bryan cranston", "Breaking Bad")
	expectSeries("sci-fi", "Game of Thrones")
	expectSeries("breaking bad s02e03", "Breaking Bad")
	expectSeries("braking bad", "Breaking Bad")
	if got := f.series("darkness"); indexOf(got, "The Office") >= 0 {
		t.Errorf("series(darkness) = %v: an episode overview must not pull in its series", got)
	}
	if got := f.series("dark"); !reflect.DeepEqual(got, []string{"Dark"}) {
		t.Errorf("series(dark) = %v, want only Dark", got)
	}
}

func TestCatalogSearchSortAndFilters(t *testing.T) {
	f := newSearchFixture(t)

	// An explicit sort orders the matches by that sort instead of relevance.
	res, total, err := f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "alien", Sort: "year", Limit: 2})
	if err != nil {
		t.Fatal(err)
	}
	if total < 3 || len(res) != 2 || res[0].ID != "alien-covenant" {
		t.Fatalf("sort=year: total=%d first=%v", total, res)
	}
	// Paging walks the relevance order.
	page2, _, err := f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "alien", Limit: 1, Offset: 1})
	if err != nil || len(page2) != 1 || page2[0].ID != "aliens" {
		t.Fatalf("offset paging: %v %v", page2, err)
	}
	// Library restrictions still apply.
	res, total, err = f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "pilot", RestrictLibraries: true, AllowedLibraryIDs: []string{"lib-movies"}})
	if err != nil || total != 0 || len(res) != 0 {
		t.Fatalf("restricted search leaked: %v total=%d err=%v", res, total, err)
	}
	// Other filters combine with the query.
	res, _, err = f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "dune", Year: 1984})
	if err != nil || len(res) != 1 || res[0].ID != "dune-1984" {
		t.Fatalf("query+year filter: %v %v", res, err)
	}
	// Kind narrows before ranking.
	res, _, err = f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "pilot", Kind: "episode"})
	if err != nil || len(res) != 3 {
		t.Fatalf("kind=episode: %d results %v", len(res), err)
	}
	// Hostile input never errors.
	for _, q := range []string{`"inter"* OR (NOT) -- : ^`, `'; DROP TABLE media_items; --`, "%_%", strings.Repeat("a ", 200), "🎬"} {
		if _, _, err := f.s.ListMediaItems(f.ctx, MediaListFilter{Query: q}); err != nil {
			t.Errorf("ListMediaItems(%q): %v", q, err)
		}
		if _, err := f.s.ListSeriesFiltered(f.ctx, SeriesListFilter{Query: q}); err != nil {
			t.Errorf("ListSeriesFiltered(%q): %v", q, err)
		}
	}
}

func TestCatalogSearchScoresAreComparable(t *testing.T) {
	f := newSearchFixture(t)
	f.movie("breaking-doc", "Breaking Bad: The Documentary", 2015)

	series, err := f.s.ListSeriesFiltered(f.ctx, SeriesListFilter{Query: "breaking bad"})
	if err != nil || len(series) != 1 || series[0].SearchScore == 0 {
		t.Fatalf("series: %+v %v", series, err)
	}
	items, _, err := f.s.ListMediaItems(f.ctx, MediaListFilter{Query: "breaking bad"})
	if err != nil || len(items) == 0 {
		t.Fatalf("items: %v", err)
	}
	if items[0].ID != "breaking-doc" {
		t.Fatalf("items[0] = %s, want the movie ahead of episodes", items[0].ID)
	}
	for i, it := range items {
		if it.SearchScore <= 0 {
			t.Errorf("item %s has no score", it.ID)
		}
		if i > 0 && it.SearchScore > items[i-1].SearchScore {
			t.Errorf("items not in score order at %d: %v > %v", i, it.SearchScore, items[i-1].SearchScore)
		}
	}
	// The exact series title outranks the longer movie title; both outrank episodes.
	if !(series[0].SearchScore > items[0].SearchScore) {
		t.Errorf("series %.3f should outrank movie %.3f", series[0].SearchScore, items[0].SearchScore)
	}
	if !(items[0].SearchScore > items[1].SearchScore) {
		t.Errorf("movie %.3f should outrank episodes %.3f", items[0].SearchScore, items[1].SearchScore)
	}
	// Without a query nothing is scored.
	plain, _, _ := f.s.ListMediaItems(f.ctx, MediaListFilter{Limit: 5})
	for _, it := range plain {
		if it.SearchScore != 0 {
			t.Errorf("unscored listing carries a score: %s %.3f", it.ID, it.SearchScore)
		}
	}
}

func TestCatalogSearchIndexRefreshes(t *testing.T) {
	f := newSearchFixture(t)
	if got := f.items("nostromo"); len(got) != 0 {
		t.Fatalf("unexpected match: %v", got)
	}
	idx1, err := f.s.catalogSearchIndex(f.ctx)
	if err != nil {
		t.Fatal(err)
	}

	// A re-scan writing the same values leaves the index alone.
	it, err := f.s.GetMediaItem(f.ctx, "alien")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.s.UpsertMediaItem(f.ctx, it); err != nil {
		t.Fatal(err)
	}
	if idx2, _ := f.s.catalogSearchIndex(f.ctx); idx2 != idx1 {
		t.Errorf("unchanged upsert rebuilt the search index")
	}

	// A title edit is searchable straight away.
	it.Title = "Nostromo"
	if err := f.s.UpdateMediaItemMetadata(f.ctx, it); err != nil {
		t.Fatal(err)
	}
	if got := f.items("nostromo"); !reflect.DeepEqual(got, []string{"alien"}) {
		t.Errorf("after rename: items(nostromo) = %v", got)
	}
	// Deleted items disappear.
	if _, err := f.s.DeleteMediaItemsByIDs(f.ctx, []string{"alien"}); err != nil {
		t.Fatal(err)
	}
	if got := f.items("nostromo"); len(got) != 0 {
		t.Errorf("after delete: items(nostromo) = %v", got)
	}
}

// BenchmarkCatalogSearch measures ranking over a large catalog (5,000 movies with cast,
// 2,000 series of 50 episodes). Run with: go test -run x -bench CatalogSearch ./internal/store
func BenchmarkCatalogSearch(b *testing.B) {
	s, err := Open(context.Background(), b.TempDir()+"/bench.db")
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()
	for _, lib := range []Library{
		{ID: "lib-movies", Name: "Movies", Kind: "movies", RootPath: "/m"},
		{ID: "lib-shows", Name: "Shows", Kind: "shows", RootPath: "/s"},
	} {
		if err := s.CreateLibrary(ctx, lib); err != nil {
			b.Fatal(err)
		}
	}
	words := strings.Fields("dark star night city love war king queen last first blood river house dream shadow storm ghost iron silver golden secret lost hidden broken wild empire legend")
	var batch []MediaItem
	flush := func() {
		if err := s.UpsertMediaItemsBatch(ctx, batch); err != nil {
			b.Fatal(err)
		}
		batch = batch[:0]
	}
	for i := 0; i < 5000; i++ {
		title := fmt.Sprintf("%s %s %s %d", words[i%len(words)], words[(i/7)%len(words)], words[(i/13)%len(words)], i)
		batch = append(batch, MediaItem{
			ID: fmt.Sprintf("m%d", i), LibraryID: "lib-movies", Kind: "movie", Title: title, SortTitle: title,
			FilePath: fmt.Sprintf("/m/%d.mkv", i), Year: intp(1950 + i%70),
			CastJSON: `[{"name":"Actor One"},{"name":"Actress Two"},{"name":"Someone Else"},{"name":"Fourth Person"}]`,
			Overview: "A story about " + title,
		})
		if len(batch) == 200 {
			flush()
		}
	}
	for sIdx := 0; sIdx < 2000; sIdx++ {
		series := fmt.Sprintf("The %s %s Show %d", words[sIdx%len(words)], words[(sIdx/5)%len(words)], sIdx)
		for e := 0; e < 50; e++ {
			batch = append(batch, MediaItem{
				ID: fmt.Sprintf("e%d-%d", sIdx, e), LibraryID: "lib-shows", Kind: "episode",
				Title: fmt.Sprintf("Chapter %s %d", words[e%len(words)], e), SortTitle: series,
				SeriesTitle: series, SeasonNumber: intp(1 + e/10), EpisodeNumber: intp(1 + e%10),
				FilePath: fmt.Sprintf("/s/%d/%d.mkv", sIdx, e),
			})
			if len(batch) == 200 {
				flush()
			}
		}
	}
	flush()

	start := time.Now()
	if _, err := s.catalogSearchIndex(ctx); err != nil {
		b.Fatal(err)
	}
	b.Logf("index build: %v", time.Since(start))

	queries := []string{"d", "dark", "dark star", "the night", "intersteller dreem", "lotr", "actor one", "dark star show 12 s01e03"}
	for _, q := range queries {
		b.Run(q, func(b *testing.B) {
			for i := 0; i < b.N; i++ {
				if _, _, err := s.ListMediaItems(ctx, MediaListFilter{Query: q, Limit: 30}); err != nil {
					b.Fatal(err)
				}
				if _, err := s.ListSeriesFiltered(ctx, SeriesListFilter{Query: q}); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
