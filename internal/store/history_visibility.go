package store

import (
	"context"
	"encoding/json"
	"strings"
)

// HistoryViewer is what one user may see: the libraries they can open and their age limit.
type HistoryViewer struct {
	UserID string
	// RestrictLibraries limits the user to LibraryIDs.
	RestrictLibraries bool
	LibraryIDs        []string
	MaxContentRating  string // "" = no limit
}

// playedTitle is one title in a user's history, as the history recorded it.
type playedTitle struct {
	ItemID, LibraryID string
	Kind              string
	Name              string // the series for an episode, otherwise the title
	Series            bool
	Year              int
}

// goneName identifies a deleted title by name, to look for what the catalog still knows about it.
type goneName struct {
	Kind   string `json:"k"`
	Name   string `json:"n"`
	Series bool   `json:"-"`
	Year   int    `json:"y"`
}

// goneSeries identifies the series of a deleted episode.
type goneSeries struct {
	LibraryID string `json:"l"`
	Name      string `json:"n"`
}

// allowed is a SQL predicate for "the viewer may see media_items row m", with its arguments.
func (v HistoryViewer) allowed() (string, []any) {
	conds := []string{"1=1"}
	var args []any
	if v.RestrictLibraries {
		if len(v.LibraryIDs) == 0 {
			return "0=1", nil
		}
		conds = append(conds, "m.library_id IN (?"+strings.Repeat(",?", len(v.LibraryIDs)-1)+")")
		for _, id := range v.LibraryIDs {
			args = append(args, id)
		}
	}
	if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), v.MaxContentRating); clause != "" {
		conds = append(conds, clause)
		args = append(args, rArgs...)
	}
	return "(" + strings.Join(conds, " AND ") + ")", args
}

// HiddenHistoryItems returns the items in a user's history that they may not see now, because of
// their age limit or because the title is in a library they can't open. History rows keep their own
// copy of a title's name, so without this they would go on naming it.
//
// A deleted item is hidden too when the catalog still shows it should be: its series has a locked
// rating above the limit, or the same film or series is still there and every copy is out of reach.
// One the catalog knows nothing more about is not hidden.
func (s *Store) HiddenHistoryItems(ctx context.Context, v HistoryViewer) ([]string, error) {
	if v.UserID == "" || (!v.RestrictLibraries && v.MaxContentRating == "") {
		return nil, nil
	}
	allowed, allowedArgs := v.allowed()
	rows, err := s.reader.QueryContext(ctx, `
		SELECT p.item_id, p.library_id, p.kind, p.title, p.series_title, p.year,
		       m.id IS NOT NULL, m.id IS NOT NULL AND `+allowed+`
		FROM (
			SELECT DISTINCT item_id, library_id, kind, title, series_title, year
			FROM playback_history WHERE user_id = ?
		) p
		LEFT JOIN media_items m ON m.id = p.item_id
	`, append(allowedArgs, v.UserID)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hidden := map[string]bool{}
	var gone []playedTitle
	for rows.Next() {
		var p playedTitle
		var title, series string
		var exists, visible bool
		if err := rows.Scan(&p.ItemID, &p.LibraryID, &p.Kind, &title, &series, &p.Year, &exists, &visible); err != nil {
			return nil, err
		}
		if exists {
			if !visible {
				hidden[p.ItemID] = true
			}
			continue
		}
		p.Name = title
		if p.Kind == "episode" && series != "" {
			p.Name, p.Series, p.Year = series, true, 0
		}
		gone = append(gone, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := s.hideGoneTitles(ctx, v, gone, hidden); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(hidden))
	for id := range hidden {
		out = append(out, id)
	}
	return out, nil
}

// hideGoneTitles adds to hidden the deleted titles the catalog still knows to be out of reach.
func (s *Store) hideGoneTitles(ctx context.Context, v HistoryViewer, gone []playedTitle, hidden map[string]bool) error {
	names := map[goneName]bool{} // true: every copy is out of reach
	locked := map[goneSeries]bool{}
	for _, p := range gone {
		names[p.name()] = false
		if p.Series {
			locked[p.series()] = false
		}
	}
	var films, shows []goneName
	for n := range names {
		if n.Series {
			shows = append(shows, n)
		} else {
			films = append(films, n)
		}
	}
	allowed, allowedArgs := v.allowed()
	mark := func(list []goneName, query string) error {
		if len(list) == 0 {
			return nil
		}
		return s.queryKeys(ctx, list, query, allowedArgs, func(i int) { names[list[i]] = true })
	}
	if err := s.markGoneFilms(ctx, films, allowed, allowedArgs, names); err != nil {
		return err
	}
	if err := mark(shows, `
		SELECT g.key FROM json_each(?) g CROSS JOIN libraries l CROSS JOIN media_items m
		WHERE m.library_id = l.id AND m.kind = 'episode'
		  AND m.series_title = json_extract(g.value, '$.n') COLLATE NOCASE
		GROUP BY g.key HAVING MAX(`+allowed+`) = 0`); err != nil {
		return err
	}
	if clause, args := contentRatingSQLClause("o.content_rating", v.MaxContentRating); clause != "" && len(locked) > 0 {
		list := make([]goneSeries, 0, len(locked))
		for k := range locked {
			list = append(list, k)
		}
		if err := s.queryKeys(ctx, list, `
			SELECT g.key FROM json_each(?) g CROSS JOIN series_overrides o
			WHERE o.library_id = json_extract(g.value, '$.l')
			  AND o.series_title = json_extract(g.value, '$.n') COLLATE NOCASE
			  AND instr(o.locked_fields, '"content_rating"') > 0
			  AND NOT (`+clause+`)`, args, func(i int) { locked[list[i]] = true }); err != nil {
			return err
		}
	}
	for _, p := range gone {
		if names[p.name()] || (p.Series && locked[p.series()]) {
			hidden[p.ItemID] = true
		}
	}
	return nil
}

// markGoneFilms sets names to true for each deleted film whose every remaining copy is out of reach.
// There is no index on titles, so it reads the catalog once and has SQLite look each title up in the
// set of deleted ones; comparing every pair takes half a minute for a large library.
func (s *Store) markGoneFilms(ctx context.Context, films []goneName, allowed string, allowedArgs []any, names map[goneName]bool) error {
	if len(films) == 0 {
		return nil
	}
	type kindTitle struct{ kind, title string }
	byTitle := make(map[kindTitle][]goneName, len(films))
	titles := make([]string, 0, len(films))
	for _, f := range films {
		k := kindTitle{f.Kind, asciiLower(f.Name)}
		byTitle[k] = append(byTitle[k], f)
		titles = append(titles, f.Name)
	}
	data, err := json.Marshal(titles)
	if err != nil {
		return err
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT m.kind, m.title, COALESCE(m.year, 0), `+allowed+`
		FROM media_items m
		WHERE m.title COLLATE NOCASE IN (SELECT value FROM json_each(?))
	`, append(append([]any{}, allowedArgs...), string(data))...)
	if err != nil {
		return err
	}
	defer rows.Close()
	inReach := map[goneName]bool{}
	for rows.Next() {
		var k kindTitle
		var year int
		var visible bool
		if err := rows.Scan(&k.kind, &k.title, &year, &visible); err != nil {
			return err
		}
		k.title = asciiLower(k.title)
		for _, f := range byTitle[k] {
			// A year neither side knows doesn't rule a match out.
			if f.Year != 0 && year != 0 && f.Year != year {
				continue
			}
			inReach[f] = inReach[f] || visible
		}
	}
	for f, visible := range inReach {
		names[f] = !visible
	}
	return rows.Err()
}

func (p playedTitle) name() goneName {
	return goneName{Kind: p.Kind, Name: p.Name, Series: p.Series, Year: p.Year}
}

func (p playedTitle) series() goneSeries {
	return goneSeries{LibraryID: p.LibraryID, Name: p.Name}
}

// queryKeys runs a query over list, passed as its first argument in JSON, that selects positions in it.
func (s *Store) queryKeys(ctx context.Context, list any, query string, args []any, fn func(int)) error {
	data, err := json.Marshal(list)
	if err != nil {
		return err
	}
	rows, err := s.reader.QueryContext(ctx, query, append([]any{string(data)}, args...)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var i int
		if err := rows.Scan(&i); err != nil {
			return err
		}
		fn(i)
	}
	return rows.Err()
}
