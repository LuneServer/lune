package store

import (
	"context"
	"sort"
	"strings"
	"unicode"
)

// Series grouping keys on media_items.series_title, which is parsed per file. Releases of
// one show often spell it differently ("I'm Looking for Zombie" vs "I'm Looking for a Zombie",
// "Re:Zero" vs "Re Zero"), which splits a show into several series. CanonicalizeSeriesTitles
// rewrites the episodes of one show to a single series_title after each scan:
//
//  1. Episodes that share a series tmdb_id are one show and take the title most of them use
//     (ties go to the title of the earliest episode).
//  2. Episodes without a tmdb_id whose normalised title matches a title variant of exactly one
//     TMDB-bound show join that show.
//  3. The remaining episodes are grouped by normalised title (case, punctuation, and the
//     articles a/an/the ignored) and take the most common spelling.

// SeriesTitleRow is one episode's grouping input.
type SeriesTitleRow struct {
	ID      string
	Title   string
	TMDBID  string
	Season  int
	Episode int
}

// NormalizeSeriesKey folds a series title into a comparison key: lowercase letters and digits
// separated by single spaces, apostrophes dropped, and the articles a/an/the removed.
func NormalizeSeriesKey(title string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(title) {
		switch {
		case r == '\'' || r == '’' || r == '`':
			// "I'm" and "Im" compare equal.
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
		default:
			b.WriteRune(' ')
		}
	}
	words := strings.Fields(b.String())
	kept := words[:0]
	for _, w := range words {
		if w == "a" || w == "an" || w == "the" {
			continue
		}
		kept = append(kept, w)
	}
	if len(kept) == 0 {
		// A title made only of articles or symbols keeps its plain lowercase form.
		return strings.Join(words, " ")
	}
	return strings.Join(kept, " ")
}

// PlanSeriesTitleMerges returns the episodes whose series_title should change, keyed by item ID.
func PlanSeriesTitleMerges(rows []SeriesTitleRow) map[string]string {
	renames, _ := PlanSeriesTitles(rows, nil)
	return renames
}

// SeriesOverrideRef is what title planning needs to know about one admin series override.
type SeriesOverrideRef struct {
	ID string
	// SeriesTitle is the grouping title the override is attached to ("" when detached).
	SeriesTitle string
	TMDBID      string
	// Aliases are normalised title keys (NormalizeSeriesKey) the series has gone by.
	Aliases []string
	// LockedTitle is the admin's series title when the title is locked, else "".
	LockedTitle string
}

// SeriesOverrideAttachment is where an override sits after planning, plus what it learned.
type SeriesOverrideAttachment struct {
	ID          string
	SeriesTitle string // "" detaches it (no episodes match, and its old title went to another series)
	TMDBID      string
	Aliases     []string
	Changed     bool
}

type titleGroup struct {
	rows      []SeriesTitleRow
	tmdbID    string
	canonical string
	final     string
	override  int // index into overrides, -1 when none
}

// PlanSeriesTitles merges differently spelled series titles exactly like before (one title
// per TMDB series, unbound episodes joining the one TMDB show that uses their title, the rest
// merged by normalised title) and only then lets admin overrides rename whole merged groups:
// a group whose TMDB ID or title keys match an override takes its locked title. Overrides are
// expected most recently edited first; that order breaks ties.
func PlanSeriesTitles(rows []SeriesTitleRow, overrides []SeriesOverrideRef) (map[string]string, []SeriesOverrideAttachment) {
	out := make(map[string]string)
	sorted := append([]SeriesTitleRow(nil), rows...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Season != sorted[j].Season {
			return seasonOrder(sorted[i].Season) < seasonOrder(sorted[j].Season)
		}
		if sorted[i].Episode != sorted[j].Episode {
			return sorted[i].Episode < sorted[j].Episode
		}
		return sorted[i].ID < sorted[j].ID
	})

	matchKeys := make([]map[string]struct{}, len(overrides))
	for i, o := range overrides {
		keys := make(map[string]struct{}, len(o.Aliases)+2)
		for _, k := range append(append([]string(nil), o.Aliases...), NormalizeSeriesKey(o.SeriesTitle), NormalizeSeriesKey(o.LockedTitle)) {
			if k != "" {
				keys[k] = struct{}{}
			}
		}
		matchKeys[i] = keys
	}
	groupKeys := func(g *titleGroup) map[string]struct{} {
		keys := make(map[string]struct{}, 2)
		for _, r := range g.rows {
			keys[NormalizeSeriesKey(r.Title)] = struct{}{}
		}
		return keys
	}
	intersects := func(a, b map[string]struct{}) bool {
		for k := range a {
			if _, ok := b[k]; ok {
				return true
			}
		}
		return false
	}
	claimed := make([]bool, len(overrides))
	finalize := func(g *titleGroup) {
		g.final = g.canonical
		if g.override >= 0 {
			claimed[g.override] = true
			if t := overrides[g.override].LockedTitle; t != "" {
				g.final = t
			}
		}
		for _, r := range g.rows {
			if r.Title != g.final {
				out[r.ID] = g.final
			}
		}
	}

	// 1. One title per TMDB series.
	byTMDB := make(map[string]*titleGroup)
	var tmdbGroups []*titleGroup
	var unbound []SeriesTitleRow
	for _, r := range sorted {
		if r.TMDBID == "" {
			unbound = append(unbound, r)
			continue
		}
		g, ok := byTMDB[r.TMDBID]
		if !ok {
			g = &titleGroup{tmdbID: r.TMDBID, override: -1}
			byTMDB[r.TMDBID] = g
			tmdbGroups = append(tmdbGroups, g)
		}
		g.rows = append(g.rows, r)
	}
	for _, g := range tmdbGroups {
		g.canonical = majorityTitle(g.rows)
	}
	// An override bound to a TMDB ID belongs to that show. One without a TMDB ID takes the single
	// TMDB show whose title keys it knows (two shows sharing a title, say both "The Office"s,
	// are ambiguous unless one carries the override's attached title).
	for i, o := range overrides {
		if o.TMDBID == "" {
			continue
		}
		if g, ok := byTMDB[o.TMDBID]; ok && g.override < 0 {
			g.override = i
		}
	}
	for i, o := range overrides {
		if o.TMDBID != "" {
			continue
		}
		var candidates []*titleGroup
		for _, g := range tmdbGroups {
			if g.override < 0 && intersects(groupKeys(g), matchKeys[i]) {
				candidates = append(candidates, g)
			}
		}
		switch {
		case len(candidates) == 1:
			candidates[0].override = i
		case len(candidates) > 1:
			for _, g := range candidates {
				if o.SeriesTitle != "" && strings.EqualFold(g.canonical, o.SeriesTitle) {
					g.override = i
					break
				}
			}
		}
	}

	// Normalised title variant -> final titles of TMDB shows using it.
	variantOwners := make(map[string]map[string]struct{})
	addVariant := func(key, final string) {
		if key == "" {
			return
		}
		if variantOwners[key] == nil {
			variantOwners[key] = make(map[string]struct{})
		}
		variantOwners[key][final] = struct{}{}
	}
	for _, g := range tmdbGroups {
		finalize(g)
		for k := range groupKeys(g) {
			addVariant(k, g.final)
		}
		if g.override >= 0 {
			// Titles the show went by before an admin renamed it still join it.
			for k := range matchKeys[g.override] {
				addVariant(k, g.final)
			}
		}
	}

	// 2. Unbound episodes join the single TMDB show that already uses their title.
	// 3. Otherwise they merge with other unbound episodes by normalised title.
	byKey := make(map[string]*titleGroup)
	var keyGroups []*titleGroup
	for _, r := range unbound {
		key := NormalizeSeriesKey(r.Title)
		if owners := variantOwners[key]; len(owners) == 1 {
			for final := range owners {
				if r.Title != final {
					out[r.ID] = final
				}
			}
			continue
		}
		g, ok := byKey[key]
		if !ok {
			g = &titleGroup{override: -1}
			byKey[key] = g
			keyGroups = append(keyGroups, g)
		}
		g.rows = append(g.rows, r)
	}
	for _, g := range keyGroups {
		g.canonical = majorityTitle(g.rows)
		keys := groupKeys(g)
		// Prefer an override attached to this very title, then any that knows the key.
		for pass := 0; pass < 2 && g.override < 0; pass++ {
			for i, o := range overrides {
				if claimed[i] && pass == 0 {
					continue
				}
				if pass == 0 && strings.EqualFold(o.SeriesTitle, g.canonical) {
					g.override = i
					break
				}
				if pass == 1 && !overrideOnTMDBGroup(i, tmdbGroups) && intersects(keys, matchKeys[i]) {
					g.override = i
					break
				}
			}
		}
		finalize(g)
	}

	// Where each override ends up, and the TMDB ID / title keys it learned on the way.
	attachments := make([]SeriesOverrideAttachment, len(overrides))
	// Every title a series uses after this plan; an override that claimed none of those series
	// must not stay attached to one (its locked fields would show on an unrelated show).
	liveTitles := make(map[string]struct{})
	for _, g := range append(append([]*titleGroup(nil), tmdbGroups...), keyGroups...) {
		liveTitles[strings.ToLower(g.final)] = struct{}{}
	}
	for i, o := range overrides {
		a := SeriesOverrideAttachment{ID: o.ID, SeriesTitle: o.SeriesTitle, TMDBID: o.TMDBID}
		aliases := make(map[string]struct{}, len(o.Aliases))
		for _, k := range o.Aliases {
			if k != "" {
				aliases[k] = struct{}{}
			}
		}
		found := false
		for _, g := range append(append([]*titleGroup(nil), tmdbGroups...), keyGroups...) {
			if g.override != i {
				continue
			}
			if !found {
				a.SeriesTitle = g.final
				found = true
			}
			if a.TMDBID == "" && g.tmdbID != "" {
				a.TMDBID = g.tmdbID
			}
			for k := range groupKeys(g) {
				aliases[k] = struct{}{}
			}
			aliases[NormalizeSeriesKey(g.final)] = struct{}{}
		}
		a.Aliases = sortedKeys(aliases)
		attachments[i] = a
	}
	for i := range attachments {
		a := &attachments[i]
		o := overrides[i]
		if !claimed[i] && a.SeriesTitle != "" {
			// An unclaimed override keeps its title (so it re-attaches if those episodes come back)
			// unless a series it does not belong to now uses it.
			if _, taken := liveTitles[strings.ToLower(a.SeriesTitle)]; taken {
				a.SeriesTitle = ""
			}
		}
		a.Changed = a.SeriesTitle != o.SeriesTitle || a.TMDBID != o.TMDBID || !sameStrings(a.Aliases, sortedUnique(o.Aliases))
	}
	return out, attachments
}

func overrideOnTMDBGroup(i int, groups []*titleGroup) bool {
	for _, g := range groups {
		if g.override == i {
			return true
		}
	}
	return false
}

func sortedKeys(m map[string]struct{}) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func sortedUnique(in []string) []string {
	m := make(map[string]struct{}, len(in))
	for _, k := range in {
		if k != "" {
			m[k] = struct{}{}
		}
	}
	return sortedKeys(m)
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// seasonOrder sorts specials (season 0) and unknown seasons after regular seasons so the
// earliest regular episode breaks title ties.
func seasonOrder(season int) int {
	if season <= 0 {
		return 1 << 20
	}
	return season
}

// majorityTitle picks the most common title in group; group is already in episode order, so
// ties go to the title that appears first.
func majorityTitle(group []SeriesTitleRow) string {
	counts := make(map[string]int, 2)
	best, bestCount := "", 0
	for _, r := range group {
		counts[r.Title]++
	}
	for _, r := range group {
		if c := counts[r.Title]; c > bestCount {
			best, bestCount = r.Title, c
		}
	}
	return best
}

// CanonicalizeSeriesTitles merges differently spelled series titles of one show in a library
// (see PlanSeriesTitles), applies locked series titles from series_overrides, re-attaches each
// override to its series, and returns how many episodes were renamed.
func (s *Store) CanonicalizeSeriesTitles(ctx context.Context, libraryID string) (int, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT id, series_title, tmdb_id, COALESCE(season_number, -1), COALESCE(episode_number, -1)
		FROM media_items
		WHERE library_id = ? AND kind = 'episode' AND series_title != ''`, libraryID)
	if err != nil {
		return 0, err
	}
	var input []SeriesTitleRow
	for rows.Next() {
		var r SeriesTitleRow
		if err := rows.Scan(&r.ID, &r.Title, &r.TMDBID, &r.Season, &r.Episode); err != nil {
			rows.Close()
			return 0, err
		}
		r.TMDBID = strings.TrimSpace(r.TMDBID)
		input = append(input, r)
	}
	if err := rows.Close(); err != nil {
		return 0, err
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	overrides, err := s.ListSeriesOverrides(ctx, libraryID)
	if err != nil {
		return 0, err
	}
	refs := make([]SeriesOverrideRef, len(overrides))
	for i, o := range overrides {
		refs[i] = o.Ref()
	}

	plan, attachments := PlanSeriesTitles(input, refs)
	var changed []SeriesOverrideAttachment
	for _, a := range attachments {
		if a.Changed {
			changed = append(changed, a)
		}
	}
	if len(plan) == 0 && len(changed) == 0 {
		return 0, nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `UPDATE media_items SET series_title = ? WHERE id = ? AND library_id = ?`)
	if err != nil {
		return 0, err
	}
	defer stmt.Close()
	for id, title := range plan {
		if _, err := stmt.ExecContext(ctx, title, id, libraryID); err != nil {
			return 0, err
		}
	}
	if err := saveOverrideAttachments(ctx, tx, libraryID, changed); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return len(plan), nil
}
