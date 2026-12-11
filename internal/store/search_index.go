package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Catalog search.
//
// Title search runs on an in-memory index of every item's and series' names (titles,
// original titles, series titles and admin title overrides), people (cast and directors)
// and genres. It is built from SQLite on the first search and rebuilt when
// search_index_state.version changes; triggers (migration 038) bump that version whenever
// a searchable column changes. A search ranks candidates in Go and hands their IDs, in
// rank order, to the usual SQL listing, which still applies library ACLs, content ratings
// and every filter.
//
// Ranking, from strongest to weakest:
//
//	title tier (2–4.5)  every required query word matches a word of one name, exactly, by
//	                    prefix, across a hyphen or space ("spiderman" ↔ "Spider-Man",
//	                    "spider man" ↔ "Spiderman"), as the same number ("2" ↔ "II" ↔
//	                    "two") or, for longer words not found anywhere in the catalog,
//	                    within one or two typos. Exact titles, titles that start with the
//	                    query, in-order phrases and short titles rank first; a year in the
//	                    query lifts titles from that year.
//	acronym (1.5–1.9)   "lotr", "got", "himym".
//	people (1.0–1.5)    every query word in one cast member's or director's name.
//	genre (0.8)         "horror", "sci-fi", "comedies".
//	year (0.7)          a bare year ("1994") lists that year's titles.
//	overview (0.3–0.4)  whole words found in an item's overview or tagline (not episodes),
//	                    at most searchOverviewHits, after everything else.

const (
	searchMaxItemHits    = 2000
	searchMaxSeriesHits  = 1000
	searchOverviewHits   = 24
	searchMaxQueryTokens = 12
	noTerm               = ^uint32(0)
)

type searchDocKind uint8

const (
	searchDocItem searchDocKind = iota // movie, track, other
	searchDocEpisode
	searchDocSeries
)

// searchField is one tokenized name: a title, an original title, a series title or a
// person's name.
type searchField struct {
	shared int      // match-cache slot for series titles shared by many episodes, else -1
	toks   []uint32 // vocabulary IDs of its words
	joins  []uint32 // joins[i] = ID of toks[i]+toks[i+1] (noTerm if absent)
	acr    string   // initials, leading article skipped ("lotrtrotk"); "" under two words
	start  int      // index of the first word after a leading article
}

type searchDoc struct {
	kind      searchDocKind
	itemKind  string // media_items.kind (movie, episode, track, other); "" for series
	id        string // item ID (items and episodes)
	libraryID string
	series    string // series_title (episodes and series)
	sortKey   string
	year      int
	season    int // -1 when unknown
	episode   int
	absEp     int
	votes     int
	names     []*searchField
	seriesFld *searchField // episodes: their series' title (shared with the series doc)
	people    []*searchField
	genres    []string // compact folded genre names
}

type searchIndex struct {
	version int64
	vocab   map[string]uint32
	terms   []string
	runes   [][]rune
	canon   []string // canonToken of each term
	shared  int      // number of shared (series title) fields
	docs    []searchDoc
	built   time.Time
}

// searchIndexHolder caches the index on the Store.
type searchIndexHolder struct {
	mu      sync.RWMutex
	idx     *searchIndex
	buildMu sync.Mutex
}

// catalogSearchIndex returns an index no older than the current search_index_state version.
// While another request is rebuilding it, the previous index is served instead of waiting
// (results are still checked against SQLite, so a stale index can miss brand-new titles
// for a moment but never shows deleted or forbidden ones).
func (s *Store) catalogSearchIndex(ctx context.Context) (*searchIndex, error) {
	var version int64
	if err := s.reader.QueryRowContext(ctx, `SELECT version FROM search_index_state WHERE id = 1`).Scan(&version); err != nil {
		return nil, err
	}
	h := &s.search
	h.mu.RLock()
	cur := h.idx
	h.mu.RUnlock()
	if cur != nil && cur.version == version {
		return cur, nil
	}
	if cur != nil {
		if !h.buildMu.TryLock() {
			return cur, nil
		}
	} else {
		h.buildMu.Lock()
	}
	defer h.buildMu.Unlock()
	h.mu.RLock()
	cur = h.idx
	h.mu.RUnlock()
	if cur != nil && cur.version >= version {
		return cur, nil
	}
	// A palette search is cancelled on the next keystroke; finish the build regardless so
	// the following search can use it.
	bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	idx, err := s.buildSearchIndex(bctx)
	if err != nil {
		if cur != nil {
			return cur, nil
		}
		return nil, err
	}
	h.mu.Lock()
	h.idx = idx
	h.mu.Unlock()
	return idx, nil
}

type searchIndexBuilder struct {
	ix *searchIndex
}

func (b *searchIndexBuilder) term(t string) uint32 {
	if id, ok := b.ix.vocab[t]; ok {
		return id
	}
	id := uint32(len(b.ix.terms))
	b.ix.vocab[t] = id
	b.ix.terms = append(b.ix.terms, t)
	b.ix.runes = append(b.ix.runes, []rune(t))
	b.ix.canon = append(b.ix.canon, canonToken(t))
	return id
}

// field tokenizes text into a searchField ("" or no words gives nil).
func (b *searchIndexBuilder) field(text string, withAcronym bool) *searchField {
	words := tokenizeSearchText(text)
	if len(words) == 0 {
		return nil
	}
	f := &searchField{shared: -1, toks: make([]uint32, len(words))}
	for i, w := range words {
		f.toks[i] = b.term(w)
	}
	if len(words) > 1 {
		f.joins = make([]uint32, len(words)-1)
		for i := 0; i+1 < len(words); i++ {
			f.joins[i] = b.term(words[i] + words[i+1])
		}
		if leadingArticles[words[0]] {
			f.start = 1
		}
	}
	if withAcronym && len(words)-f.start >= 2 {
		var acr strings.Builder
		for _, w := range words[f.start:] {
			r, _ := utf8.DecodeRuneInString(w)
			acr.WriteRune(r)
		}
		f.acr = acr.String()
	}
	return f
}

// people decodes a cast/directors JSON array (strings or {"name": ...} objects) into name
// fields, at most limit of them.
func (b *searchIndexBuilder) people(raw string, limit int, seen map[string]bool, out []*searchField) []*searchField {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" || raw == "null" {
		return out
	}
	var list []json.RawMessage
	if err := json.Unmarshal([]byte(raw), &list); err != nil {
		return out
	}
	n := 0
	for _, el := range list {
		if n >= limit {
			break
		}
		var name string
		if err := json.Unmarshal(el, &name); err != nil {
			var obj struct {
				Name string `json:"name"`
			}
			if json.Unmarshal(el, &obj) != nil {
				continue
			}
			name = obj.Name
		}
		key := strings.ToLower(strings.TrimSpace(name))
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		if f := b.field(name, false); f != nil {
			out = append(out, f)
			n++
		}
	}
	return out
}

func compactGenres(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" {
		return nil
	}
	var list []string
	if json.Unmarshal([]byte(raw), &list) != nil {
		return nil
	}
	out := make([]string, 0, len(list))
	for _, g := range list {
		if c := strings.Join(tokenizeSearchText(g), ""); c != "" {
			out = append(out, c)
		}
	}
	return out
}

// asciiLower lowercases ASCII letters only, like SQLite's NOCASE collation.
func asciiLower(s string) string {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c >= 'A' && c <= 'Z' {
			b := []byte(s)
			for j := i; j < len(b); j++ {
				if b[j] >= 'A' && b[j] <= 'Z' {
					b[j] += 'a' - 'A'
				}
			}
			return string(b)
		}
	}
	return s
}

func seriesKey(libraryID, seriesTitle string) string {
	return libraryID + "\x00" + asciiLower(seriesTitle)
}

func (s *Store) buildSearchIndex(ctx context.Context) (*searchIndex, error) {
	tx, err := s.reader.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	ix := &searchIndex{vocab: make(map[string]uint32, 1<<14), built: time.Now()}
	b := &searchIndexBuilder{ix: ix}
	if err := tx.QueryRowContext(ctx, `SELECT version FROM search_index_state WHERE id = 1`).Scan(&ix.version); err != nil {
		return nil, err
	}

	// Series-level details first, so episodes can share their series' title field.
	type seriesAcc struct {
		doc      *searchDoc
		names    map[string]bool
		original string
		minYear  int
	}
	series := map[string]*seriesAcc{}
	var seriesOrder []string

	rows, err := tx.QueryContext(ctx, `
		SELECT id, library_id, kind, title, original_title, series_title, sort_title,
		       COALESCE(year, 0), COALESCE(season_number, -1), COALESCE(episode_number, -1),
		       COALESCE(absolute_episode_number, -1), COALESCE(rating_votes, 0),
		       CASE WHEN kind = 'episode' THEN '' ELSE genres_json END,
		       CASE WHEN kind = 'episode' THEN '' ELSE cast_json END,
		       CASE WHEN kind = 'episode' THEN '' ELSE directors_json END
		FROM media_items
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var d searchDoc
		var kind, title, original, seriesTitle, sortTitle, genres, cast, directors string
		if err := rows.Scan(&d.id, &d.libraryID, &kind, &title, &original, &seriesTitle, &sortTitle,
			&d.year, &d.season, &d.episode, &d.absEp, &d.votes, &genres, &cast, &directors); err != nil {
			return nil, err
		}
		d.itemKind = kind
		d.sortKey = strings.ToLower(sortTitle)
		if d.sortKey == "" {
			d.sortKey = strings.ToLower(title)
		}
		if kind == "episode" && seriesTitle != "" {
			d.kind = searchDocEpisode
			d.series = seriesTitle
			key := seriesKey(d.libraryID, seriesTitle)
			acc := series[key]
			if acc == nil {
				acc = &seriesAcc{
					doc: &searchDoc{
						kind: searchDocSeries, libraryID: d.libraryID, series: seriesTitle,
						sortKey: strings.ToLower(seriesTitle), season: -1, episode: -1, absEp: -1,
					},
					names: map[string]bool{},
				}
				acc.doc.seriesFld = b.field(seriesTitle, true)
				if acc.doc.seriesFld != nil {
					acc.doc.seriesFld.shared = ix.shared
					ix.shared++
					acc.doc.names = append(acc.doc.names, acc.doc.seriesFld)
				}
				acc.names[strings.ToLower(seriesTitle)] = true
				series[key] = acc
				seriesOrder = append(seriesOrder, key)
			}
			if d.votes > acc.doc.votes {
				acc.doc.votes = d.votes
			}
			if d.year > 0 && (acc.minYear == 0 || d.year < acc.minYear) {
				acc.minYear = d.year
			}
			// Episode rows carry the show's original title (anime romaji/kana and the like).
			if o := strings.TrimSpace(original); o != "" && !acc.names[strings.ToLower(o)] {
				acc.names[strings.ToLower(o)] = true
				if f := b.field(o, true); f != nil {
					acc.doc.names = append(acc.doc.names, f)
				}
			}
			d.seriesFld = acc.doc.seriesFld
			if f := b.field(title, false); f != nil {
				d.names = append(d.names, f)
			}
		} else {
			d.kind = searchDocItem
			if f := b.field(title, true); f != nil {
				d.names = append(d.names, f)
			}
			if o := strings.TrimSpace(original); o != "" && !strings.EqualFold(o, title) {
				if f := b.field(o, true); f != nil {
					d.names = append(d.names, f)
				}
			}
			seen := map[string]bool{}
			d.people = b.people(directors, 4, seen, d.people)
			d.people = b.people(cast, 16, seen, d.people)
			d.genres = compactGenres(genres)
		}
		ix.docs = append(ix.docs, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	// One episode per series supplies the show's cast and genres (episodes carry the
	// series' main cast, not guest stars).
	repRows, err := tx.QueryContext(ctx, `
		SELECT m.library_id, m.series_title, m.genres_json, m.cast_json
		FROM media_items m
		WHERE m.rowid IN (
			SELECT COALESCE(MIN(CASE WHEN cast_json NOT IN ('', '[]') THEN rowid END), MIN(rowid))
			FROM media_items
			WHERE kind = 'episode' AND series_title != ''
			GROUP BY library_id, series_title COLLATE NOCASE
		)
	`)
	if err != nil {
		return nil, err
	}
	defer repRows.Close()
	type seriesExtra struct{ genres, cast string }
	extras := map[string]seriesExtra{}
	for repRows.Next() {
		var lib, title, genres, cast string
		if err := repRows.Scan(&lib, &title, &genres, &cast); err != nil {
			return nil, err
		}
		extras[seriesKey(lib, title)] = seriesExtra{genres: genres, cast: cast}
	}
	if err := repRows.Err(); err != nil {
		return nil, err
	}
	repRows.Close()

	ovRows, err := tx.QueryContext(ctx, `
		SELECT library_id, series_title, title, original_title, genres_json, cast_json, locked_fields
		FROM series_overrides
		WHERE COALESCE(series_title, '') != ''
	`)
	if err != nil {
		return nil, err
	}
	defer ovRows.Close()
	for ovRows.Next() {
		var lib, st, title, original, genres, cast, locked string
		if err := ovRows.Scan(&lib, &st, &title, &original, &genres, &cast, &locked); err != nil {
			return nil, err
		}
		key := seriesKey(lib, st)
		acc := series[key]
		if acc == nil {
			continue
		}
		for _, n := range []string{title, original} {
			n = strings.TrimSpace(n)
			if n == "" || acc.names[strings.ToLower(n)] {
				continue
			}
			acc.names[strings.ToLower(n)] = true
			if f := b.field(n, true); f != nil {
				acc.doc.names = append(acc.doc.names, f)
			}
		}
		ex := extras[key]
		if strings.Contains(locked, `"genres"`) {
			ex.genres = genres
		}
		if strings.Contains(locked, `"cast"`) {
			ex.cast = cast
		}
		extras[key] = ex
	}
	if err := ovRows.Err(); err != nil {
		return nil, err
	}
	ovRows.Close()

	for _, key := range seriesOrder {
		acc := series[key]
		acc.doc.year = acc.minYear
		ex := extras[key]
		acc.doc.genres = compactGenres(ex.genres)
		acc.doc.people = b.people(ex.cast, 16, map[string]bool{}, nil)
		ix.docs = append(ix.docs, *acc.doc)
	}
	// Episodes point at the series doc's field, which is shared and unchanged by the copy.
	return ix, nil
}

// --- Query evaluation ---------------------------------------------------------------

// tokenQuality scores how well a query token matches each vocabulary term (0 = no match).
type tokenQuality []float32

const (
	qualExact     = 1.0
	qualCanon     = 0.95
	qualTypo1     = 0.72
	qualTypo2     = 0.6
	qualTypoPref  = 0.5
	qualSubstring = 0.7
)

// qualities computes, for one query token, its match quality against every term.
// exact reports whether any term matched exactly, as a number or by prefix (typo matching
// only runs when none did).
func (ix *searchIndex) qualities(tok string, last bool) (q tokenQuality, exact bool) {
	q = make(tokenQuality, len(ix.terms))
	canon := canonToken(tok)
	tokLen := utf8.RuneCountInString(tok)
	unspaced := hasUnspacedScript(tok)
	found := false
	for i, t := range ix.terms {
		switch {
		case t == tok:
			q[i] = qualExact
		case canon != "" && ix.canon[i] == canon:
			q[i] = qualCanon
		case strings.HasPrefix(t, tok):
			// Partial words: closer to whole is better; a finished (non-last) word that is
			// only a prefix is weaker than the word being typed.
			ratio := float32(tokLen) / float32(utf8.RuneCountInString(t))
			v := 0.55 + 0.35*ratio
			if !last {
				v -= 0.1
			}
			q[i] = v
		case unspaced && strings.Contains(t, tok):
			q[i] = qualSubstring
		default:
			continue
		}
		found = true
	}
	if found {
		return q, true
	}
	// Nothing in the catalog spells it this way: allow typos.
	budget := typoBudget(tokLen)
	if budget == 0 || isDigits(tok) {
		return q, false
	}
	qr := []rune(tok)
	for i, tr := range ix.runes {
		if d := editDistanceWithin(qr, tr, budget); d <= budget {
			if d <= 1 {
				q[i] = qualTypo1
			} else {
				q[i] = qualTypo2
			}
			continue
		}
		// The word being typed: compare with the start of longer terms.
		if last && len(tr) > len(qr) {
			best := budget + 1
			for n := len(qr) - 1; n <= len(qr)+1 && n <= len(tr); n++ {
				if n < 1 {
					continue
				}
				if d := editDistanceWithin(qr, tr[:n], budget); d < best {
					best = d
				}
			}
			if best <= budget {
				q[i] = qualTypoPref
			}
		}
	}
	return q, false
}

type tokMatch struct {
	qual float32
	pos  int
	span int
}

// queryVariant is one reading of the query's words (the original, or with two adjacent
// words joined: "spider man" -> "spiderman").
type queryVariant struct {
	toks     []string
	required []bool
	yearIdx  int
	quals    []tokenQuality
	cache    [][]tokMatch // per shared field slot
	scratch  []tokMatch   // reused for unshared fields
}

type searchEval struct {
	ix         *searchIndex
	q          searchQuery
	variants   []*queryVariant
	acronym    string // single-word query usable as an acronym
	genre      string // compact query compared with genres
	year       int    // the year token's value, 0 if none
	yearOnly   bool   // the query is just a year
	peopleOK   bool
	numberToks map[int]int // token index -> value, for episode numbers
}

func (ix *searchIndex) newEval(q searchQuery) *searchEval {
	if len(q.Tokens) > searchMaxQueryTokens {
		q.Tokens = q.Tokens[:searchMaxQueryTokens]
		q.Required = q.Required[:searchMaxQueryTokens]
		if q.YearIndex >= searchMaxQueryTokens {
			q.YearIndex = -1
		}
	}
	e := &searchEval{ix: ix, q: q}
	type qualEntry struct {
		q     tokenQuality
		exact bool
	}
	qualCache := map[string]qualEntry{}
	qualOf := func(tok string, last bool) (tokenQuality, bool) {
		key := tok
		if last {
			key += "\x00"
		}
		if v, ok := qualCache[key]; ok {
			return v.q, v.exact
		}
		q, exact := ix.qualities(tok, last)
		qualCache[key] = qualEntry{q, exact}
		return q, exact
	}
	qual := func(tok string, last bool) tokenQuality { q, _ := qualOf(tok, last); return q }
	n := len(q.Tokens)
	base := &queryVariant{toks: q.Tokens, required: q.Required, yearIdx: q.YearIndex}
	for i, t := range q.Tokens {
		base.quals = append(base.quals, qual(t, i == n-1))
	}
	e.variants = append(e.variants, base)
	// Joined-word variants, only when the joined word exists in the catalog.
	for i := 0; i+1 < n; i++ {
		if i == q.YearIndex || i+1 == q.YearIndex {
			continue
		}
		joined := q.Tokens[i] + q.Tokens[i+1]
		jq, exact := qualOf(joined, i+1 == n-1)
		if !exact {
			continue
		}
		v := &queryVariant{yearIdx: -1}
		for j := 0; j < n; j++ {
			switch {
			case j == i:
				v.toks = append(v.toks, joined)
				v.required = append(v.required, true)
				v.quals = append(v.quals, jq)
			case j == i+1:
				continue
			default:
				if j == q.YearIndex {
					v.yearIdx = len(v.toks)
				}
				v.toks = append(v.toks, q.Tokens[j])
				v.required = append(v.required, q.Required[j])
				v.quals = append(v.quals, base.quals[j])
			}
		}
		e.variants = append(e.variants, v)
	}
	for _, v := range e.variants {
		v.cache = make([][]tokMatch, ix.shared)
		v.scratch = make([]tokMatch, len(v.toks))
	}

	content := 0
	for i := range q.Tokens {
		if q.Required[i] && i != q.YearIndex {
			content++
		}
	}
	if q.YearIndex >= 0 {
		e.year = atoiSafe(q.Tokens[q.YearIndex])
	}
	if n == 1 && isYearToken(q.Tokens[0]) {
		e.year = atoiSafe(q.Tokens[0])
		e.yearOnly = true
	}
	if n == 1 {
		t := q.Tokens[0]
		if l := utf8.RuneCountInString(t); l >= 2 && l <= 10 && isLetters(t) {
			e.acronym = t
		}
	}
	var compact strings.Builder
	for i, t := range q.Tokens {
		if i != q.YearIndex {
			compact.WriteString(t)
		}
	}
	e.genre = compact.String()
	// People need two words ("tom h") or one whole surname-length word ("hanks").
	e.peopleOK = content >= 2 || (content == 1 && func() bool {
		for i, t := range q.Tokens {
			if q.Required[i] && i != q.YearIndex {
				return utf8.RuneCountInString(t) >= 4
			}
		}
		return false
	}())
	e.numberToks = map[int]int{}
	for i, t := range q.Tokens {
		if isDigits(t) && len(t) <= 4 && i != q.YearIndex {
			e.numberToks[i] = atoiSafe(t)
		}
	}
	return e
}

func atoiSafe(s string) int {
	n := 0
	for i := 0; i < len(s) && i < 9; i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0
		}
		n = n*10 + int(s[i]-'0')
	}
	return n
}

// matches returns, for each token of v, its best match in f. For an unshared field the
// result lives in a scratch buffer valid until the next unshared call.
func (v *queryVariant) matches(f *searchField) []tokMatch {
	var out []tokMatch
	if f.shared >= 0 {
		if c := v.cache[f.shared]; c != nil {
			return c
		}
		out = make([]tokMatch, len(v.toks))
	} else {
		out = v.scratch
	}
	for i, ql := range v.quals {
		best := tokMatch{pos: -1}
		for p, t := range f.toks {
			if x := ql[t]; x > best.qual {
				best = tokMatch{qual: x, pos: p, span: 1}
			}
		}
		for p, t := range f.joins {
			if t == noTerm {
				continue
			}
			// A joined pair must match whole (or as the word being typed), not as a stem.
			if x := ql[t]; x > best.qual && (x >= qualCanon || i == len(v.toks)-1) {
				best = tokMatch{qual: x, pos: p, span: 2}
			}
		}
		out[i] = best
	}
	if f.shared >= 0 {
		v.cache[f.shared] = out
	}
	return out
}

// nameScore scores a single name field against the variant (0 when a required word is
// missing). doc supplies the year and episode numbers.
func (e *searchEval) nameScore(v *queryVariant, f *searchField, d *searchDoc) float32 {
	m := v.matches(f)
	return e.scoreMatches(v, m, f, d, true)
}

func (e *searchEval) scoreMatches(v *queryVariant, m []tokMatch, f *searchField, d *searchDoc, structural bool) float32 {
	var sum float32
	var nReq int
	var optional float32
	yearMatched := false
	allExact := true
	for i := range v.toks {
		q := m[i].qual
		if q == 0 && d.kind == searchDocEpisode {
			// "one piece 1000": a number naming the episode.
			if n, ok := e.numberToks[i]; ok && n > 0 && (n == d.episode || n == d.absEp) {
				q = 0.85
			}
		}
		if i == v.yearIdx {
			if q > 0 {
				yearMatched = true
				sum += q
				nReq++
			}
			continue
		}
		if !v.required[i] {
			if q > 0 {
				optional += 0.05
			}
			continue
		}
		if q == 0 {
			return 0
		}
		if q < qualCanon {
			allExact = false
		}
		sum += q
		nReq++
	}
	if nReq == 0 {
		return 0
	}
	score := 2 + sum/float32(nReq) + optional

	if structural && f != nil {
		// Matched words in query order: contiguous phrase? starting the title? whole title?
		inOrder, contiguous := true, true
		prevEnd, first, covered := -1, -1, 0
		for i := range v.toks {
			mm := m[i]
			if mm.qual == 0 || mm.pos < 0 {
				continue
			}
			if first < 0 {
				first = mm.pos
			} else {
				if mm.pos < prevEnd {
					inOrder = false
				}
				if mm.pos != prevEnd {
					contiguous = false
				}
			}
			prevEnd = mm.pos + mm.span
			covered += mm.span
		}
		if first >= 0 {
			if inOrder && contiguous {
				score += 0.25
				if first == 0 || first == f.start {
					score += 0.5
					titleWords := len(f.toks) - first
					if allExact && covered >= titleWords {
						score += 1.0
					}
				}
			} else if inOrder {
				score += 0.1
			}
			if covered > len(f.toks) {
				covered = len(f.toks)
			}
			score += 0.4 * float32(covered) / float32(len(f.toks))
		}
	}

	if e.year > 0 && !yearMatched && v.yearIdx >= 0 {
		switch {
		case d.year == e.year:
			score += 0.5
		case d.year > 0:
			score -= 0.6
		default:
			score -= 0.2
		}
	}
	return score
}

// scoreDoc is the doc's best score over every variant and tier (0 = no match).
func (e *searchEval) scoreDoc(d *searchDoc) float32 {
	q := e.q
	if q.hasEpisodeTarget() {
		switch d.kind {
		case searchDocItem:
			return 0
		case searchDocEpisode:
			if (q.Season >= 0 && d.season != q.Season) || (q.Episode >= 0 && d.episode != q.Episode) {
				return 0
			}
			if len(q.Tokens) == 0 {
				return 1
			}
		case searchDocSeries:
			if len(q.Tokens) == 0 {
				return 0
			}
		}
	}
	if len(q.Tokens) == 0 {
		return 0
	}

	var best float32
	for _, v := range e.variants {
		switch d.kind {
		case searchDocEpisode:
			// Its own title, its series' title (ranked well below the series itself), or
			// words split across both ("breaking bad ozymandias").
			var epM []tokMatch
			if len(d.names) > 0 {
				f := d.names[0]
				epM = v.matches(f)
				if s := e.scoreMatches(v, epM, f, d, true) * 0.9; s > best {
					best = s
				}
			}
			if d.seriesFld != nil {
				sm := v.matches(d.seriesFld)
				seriesOnly := e.scoreMatches(v, sm, d.seriesFld, d, false) * 0.5
				if seriesOnly > best {
					best = seriesOnly
				}
				// Words split across series and episode titles, only when the series title
				// alone does not hold them all ("breaking b" lists the show's episodes in
				// order, not those with a "b" word in their title).
				if epM != nil && seriesOnly == 0 {
					combined := make([]tokMatch, len(v.toks))
					fromEp, fromSeries := false, false
					for i := range combined {
						if epM[i].qual >= sm[i].qual {
							combined[i] = epM[i]
							if epM[i].qual > 0 {
								fromEp = true
							}
						} else {
							combined[i] = sm[i]
							fromSeries = true
						}
					}
					if fromEp && fromSeries {
						if s := e.scoreMatches(v, combined, nil, d, false) * 0.85; s > best {
							best = s
						}
					}
				}
			}
		default:
			for i, f := range d.names {
				s := e.nameScore(v, f, d)
				if i > 0 {
					s *= 0.97 // original / alternative titles
				}
				if s > best {
					best = s
				}
			}
		}
	}
	if best > 0 {
		return best + popularityBoost(d.votes)
	}

	if d.kind == searchDocEpisode {
		return 0
	}
	// Acronyms: "lotr", "got".
	if e.acronym != "" {
		for _, f := range d.names {
			if f.acr == "" {
				continue
			}
			var s float32
			if f.acr == e.acronym {
				s = 1.9
			} else if len(e.acronym) >= 3 && strings.HasPrefix(f.acr, e.acronym) {
				s = 1.5 + 0.3*float32(len(e.acronym))/float32(len(f.acr))
			}
			if s > best {
				best = s
			}
		}
	}
	// People: every word within one person's name.
	if best == 0 && e.peopleOK {
		v := e.variants[0]
		for _, p := range d.people {
			m := v.matches(p)
			var sum float32
			var n int
			ok := true
			for i := range v.toks {
				if !v.required[i] || i == v.yearIdx {
					continue
				}
				if m[i].qual == 0 || m[i].span != 1 {
					ok = false
					break
				}
				sum += m[i].qual
				n++
			}
			if !ok || n == 0 {
				continue
			}
			if n == 1 && m[firstRequired(v)].qual < qualCanon {
				continue // a lone word must be a whole name ("hanks", not "han")
			}
			if s := 1 + 0.5*sum/float32(n); s > best {
				best = s
			}
		}
	}
	if best == 0 && e.genre != "" && !e.yearOnly {
		for _, g := range d.genres {
			if genreMatches(g, e.genre) {
				best = 0.8
				break
			}
		}
	}
	if best == 0 && e.yearOnly && d.year == e.year {
		best = 0.7
	}
	if best > 0 {
		return best + popularityBoost(d.votes)
	}
	return 0
}

func firstRequired(v *queryVariant) int {
	for i := range v.toks {
		if v.required[i] && i != v.yearIdx {
			return i
		}
	}
	return 0
}

func popularityBoost(votes int) float32 {
	if votes <= 0 {
		return 0
	}
	return float32(0.02 * math.Log10(float64(votes)+1))
}

var genreAliases = map[string]string{
	"scifi": "sciencefiction", "sf": "sciencefiction", "animated": "animation", "anime": "animation",
	"doc": "documentary", "docs": "documentary", "documentaries": "documentary",
	"romcom": "romance", "romantic": "romance", "kids": "family", "musical": "music",
	"thrillers": "thriller", "westerns": "western", "comedies": "comedy", "mysteries": "mystery",
	"actionadventure": "actionadventure",
}

func genreMatches(genre, q string) bool {
	if genre == q {
		return true
	}
	if a, ok := genreAliases[q]; ok && (genre == a || strings.Contains(genre, a)) {
		return true
	}
	if strings.HasSuffix(q, "s") && genre == strings.TrimSuffix(q, "s") {
		return true
	}
	// TMDB TV genres pair words: "Sci-Fi & Fantasy", "Action & Adventure", "War & Politics".
	for _, part := range strings.Split(genre, "and") {
		if part != "" && (part == q || (strings.HasSuffix(q, "s") && part == strings.TrimSuffix(q, "s"))) {
			return true
		}
		if a, ok := genreAliases[q]; ok && part == a {
			return true
		}
	}
	return false
}

type searchHit struct {
	doc   *searchDoc
	score float32
}

// search ranks the docs accepted by want. Results are sorted best first.
func (ix *searchIndex) search(q searchQuery, want func(*searchDoc) bool, limit int) []searchHit {
	e := ix.newEval(q)
	var hits []searchHit
	for i := range ix.docs {
		d := &ix.docs[i]
		if !want(d) {
			continue
		}
		if s := e.scoreDoc(d); s > 0 {
			hits = append(hits, searchHit{doc: d, score: s})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool {
		a, b := hits[i], hits[j]
		if a.score != b.score {
			return a.score > b.score
		}
		ae, be := a.doc.kind == searchDocEpisode, b.doc.kind == searchDocEpisode
		if ae != be {
			return !ae
		}
		if ae && be {
			if a.doc.series != b.doc.series {
				return asciiLower(a.doc.series) < asciiLower(b.doc.series)
			}
			if a.doc.season != b.doc.season {
				return a.doc.season < b.doc.season
			}
			if a.doc.episode != b.doc.episode {
				return a.doc.episode < b.doc.episode
			}
		}
		if a.doc.sortKey != b.doc.sortKey {
			return a.doc.sortKey < b.doc.sortKey
		}
		return a.doc.id < b.doc.id
	})
	if limit > 0 && len(hits) > limit {
		hits = hits[:limit]
	}
	return hits
}

// --- Store entry points -------------------------------------------------------------

// searchScope narrows a search to libraries and an item kind before ranking.
type searchScope struct {
	libraryID         string
	allowedLibraryIDs []string
	restrict          bool
	kind              string
}

func (sc searchScope) libraryFilter() func(string) bool {
	allowed := map[string]bool{}
	for _, id := range sc.allowedLibraryIDs {
		allowed[id] = true
	}
	return func(lib string) bool {
		if sc.libraryID != "" && lib != sc.libraryID {
			return false
		}
		if sc.restrict && !allowed[lib] {
			return false
		}
		return true
	}
}

// searchItemIDs returns the IDs of items (movies, episodes, tracks, other) matching raw,
// best first, with each one's relevance score. Overview/tagline matches for non-episode
// items follow the ranked matches.
func (s *Store) searchItemIDs(ctx context.Context, raw string, sc searchScope) ([]string, map[string]float64, error) {
	ix, err := s.catalogSearchIndex(ctx)
	if err != nil {
		return nil, nil, err
	}
	q := parseSearchQuery(raw)
	libOK := sc.libraryFilter()
	want := func(d *searchDoc) bool {
		if d.kind == searchDocSeries || !libOK(d.libraryID) {
			return false
		}
		return sc.kind == "" || d.itemKind == sc.kind
	}
	hits := ix.search(q, want, searchMaxItemHits)
	ids := make([]string, 0, len(hits))
	scores := make(map[string]float64, len(hits))
	for _, h := range hits {
		ids = append(ids, h.doc.id)
		scores[h.doc.id] = roundScore(h.score)
	}

	if sc.kind == "episode" || q.hasEpisodeTarget() {
		return ids, scores, nil
	}
	more, err := s.searchOverviews(ctx, q, sc)
	if err != nil {
		return nil, nil, err
	}
	for i, id := range more {
		if _, seen := scores[id]; !seen {
			ids = append(ids, id)
			scores[id] = roundScore(0.4 - 0.1*float32(i)/float32(len(more)))
		}
	}
	return ids, scores, nil
}

func roundScore(v float32) float64 {
	return math.Round(float64(v)*1000) / 1000
}

// searchOverviews finds non-episode items whose overview or tagline contains every
// required query word (whole words of four or more letters), best bm25 first.
func (s *Store) searchOverviews(ctx context.Context, q searchQuery, sc searchScope) ([]string, error) {
	var words []string
	for i, t := range q.Tokens {
		if !q.Required[i] || i == q.YearIndex {
			continue
		}
		if utf8.RuneCountInString(t) < 4 || hasUnspacedScript(t) {
			return nil, nil
		}
		words = append(words, `"`+t+`"`)
	}
	if len(words) == 0 {
		return nil, nil
	}
	match := `{overview tagline} : (` + strings.Join(words, " AND ") + `)`
	where := []string{"media_items_fts MATCH ?", "m.kind != 'episode'"}
	args := []any{match}
	if sc.libraryID != "" {
		where = append(where, "m.library_id = ?")
		args = append(args, sc.libraryID)
	}
	if sc.restrict {
		if len(sc.allowedLibraryIDs) == 0 {
			return nil, nil
		}
		ph := make([]string, len(sc.allowedLibraryIDs))
		for i, id := range sc.allowedLibraryIDs {
			ph[i] = "?"
			args = append(args, id)
		}
		where = append(where, "m.library_id IN ("+strings.Join(ph, ",")+")")
	}
	if sc.kind != "" {
		where = append(where, "m.kind = ?")
		args = append(args, sc.kind)
	}
	args = append(args, searchOverviewHits)
	rows, err := s.reader.QueryContext(ctx, `
		SELECT m.id
		FROM media_items_fts
		JOIN media_items m ON m.rowid = media_items_fts.rowid
		WHERE `+strings.Join(where, " AND ")+`
		ORDER BY bm25(media_items_fts)
		LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// searchSeriesKeys returns [library_id, series_title] pairs of series matching raw, best
// first, with scores keyed by seriesKey.
func (s *Store) searchSeriesKeys(ctx context.Context, raw string, sc searchScope) ([][2]string, map[string]float64, error) {
	ix, err := s.catalogSearchIndex(ctx)
	if err != nil {
		return nil, nil, err
	}
	q := parseSearchQuery(raw)
	libOK := sc.libraryFilter()
	hits := ix.search(q, func(d *searchDoc) bool {
		return d.kind == searchDocSeries && libOK(d.libraryID)
	}, searchMaxSeriesHits)
	out := make([][2]string, 0, len(hits))
	scores := make(map[string]float64, len(hits))
	for _, h := range hits {
		out = append(out, [2]string{h.doc.libraryID, h.doc.series})
		scores[seriesKey(h.doc.libraryID, h.doc.series)] = roundScore(h.score)
	}
	return out, scores, nil
}
