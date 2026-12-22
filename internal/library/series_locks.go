package library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/LuneServer/lune/internal/store"
)

// ErrSeriesTitleTaken reports a series rename onto the title of another series in the library,
// or onto one that only differs from it in what the series-title merge ignores (case,
// punctuation, apostrophes, a/an/the). Such near-duplicates would make the merge's spelling
// lookup ambiguous and pull unmatched episodes away from the show they belong to.
var ErrSeriesTitleTaken = errors.New("another series in this library already uses that title or one too close to it")

// SeriesLockableFields lists the series fields an admin can edit and lock, in display order.
// Series metadata is otherwise derived from episodes; a locked field is stored on the series
// override and shown instead, so no scan or refresh can change it.
var SeriesLockableFields = []string{
	FieldTitle, FieldOriginalTitle, FieldYear, FieldOverview, FieldTagline,
	FieldRating, FieldContentRating, FieldGenres, FieldStudios, FieldCast, FieldPoster, FieldBackdrop,
}

// SeriesMetadataEdit is an admin's change to a series. Nil fields are left alone; every field
// set is locked unless LockedFields is given, which replaces the lock list as is. A field locked
// without a value (nil) keeps the value shown now; an empty value empties it. Unlocking a field shows
// the episode-derived value again; unlocking the title renames the series back to the title it had
// before it was locked.
type SeriesMetadataEdit struct {
	Title         *string
	OriginalTitle *string
	Year          *int // 0 clears
	Overview      *string
	Tagline       *string
	Rating        *float64
	ContentRating *string
	Genres        *[]string
	Studios       *[]string
	Cast          *[]CastEdit
	LockedFields  *[]string
}

// seriesTitleConflictError names the series a rename clashes with; it matches ErrSeriesTitleTaken.
type seriesTitleConflictError struct{ title, other string }

func (e seriesTitleConflictError) Error() string {
	if strings.EqualFold(e.title, e.other) {
		return fmt.Sprintf("a series named %q already exists in this library", e.other)
	}
	return fmt.Sprintf("%q is too close to the existing series %q", e.title, e.other)
}

func (e seriesTitleConflictError) Is(target error) bool { return target == ErrSeriesTitleTaken }

// GetSeriesOverride returns the admin override attached to a series, if there is one.
func (s *Service) GetSeriesOverride(ctx context.Context, libraryID, seriesTitle string) (store.SeriesOverride, bool, error) {
	o, err := s.store.GetSeriesOverride(ctx, libraryID, seriesTitle)
	if errors.Is(err, store.ErrNotFound) {
		return store.SeriesOverride{}, false, nil
	}
	if err != nil {
		return store.SeriesOverride{}, false, err
	}
	return o, true, nil
}

// UpdateSeriesMetadata applies an admin edit to a series and returns its override (empty when
// nothing is locked any more) and its title afterwards.
func (s *Service) UpdateSeriesMetadata(ctx context.Context, libraryID, seriesTitle string, edit SeriesMetadataEdit) (store.SeriesOverride, string, error) {
	eps, err := s.store.ListSeriesEpisodes(ctx, libraryID, seriesTitle, "", nil, false)
	if err != nil {
		return store.SeriesOverride{}, "", err
	}
	if len(eps) == 0 {
		return store.SeriesOverride{}, "", ErrNotFound
	}
	current := eps[0].Item.SeriesTitle

	o, exists, err := s.GetSeriesOverride(ctx, libraryID, current)
	if err != nil {
		return store.SeriesOverride{}, "", err
	}
	if !exists {
		o = store.SeriesOverride{LibraryID: libraryID, SeriesTitle: current, TMDBID: majorityTMDBID(eps)}
	}
	wasTitleLocked := o.Locked(FieldTitle)
	lockedBefore := append([]string(nil), o.LockedFields...)

	var edited []string
	if edit.Title != nil {
		t := strings.TrimSpace(*edit.Title)
		if t == "" {
			return store.SeriesOverride{}, "", fmt.Errorf("%w: title cannot be empty", ErrInvalidMetadata)
		}
		if len([]rune(t)) > 300 {
			return store.SeriesOverride{}, "", fmt.Errorf("%w: title is longer than 300 characters", ErrInvalidMetadata)
		}
		o.Title = t
		edited = append(edited, FieldTitle)
	}
	for _, f := range []struct {
		name string
		v    *string
		dst  *string
		max  int
	}{
		{FieldOriginalTitle, edit.OriginalTitle, &o.OriginalTitle, 300},
		{FieldOverview, edit.Overview, &o.Overview, 10000},
		{FieldTagline, edit.Tagline, &o.Tagline, 500},
		{FieldContentRating, edit.ContentRating, &o.ContentRating, 32},
	} {
		if f.v == nil {
			continue
		}
		t := strings.TrimSpace(*f.v)
		if len([]rune(t)) > f.max {
			return store.SeriesOverride{}, "", fmt.Errorf("%w: %s is longer than %d characters", ErrInvalidMetadata, f.name, f.max)
		}
		*f.dst = t
		edited = append(edited, f.name)
	}
	for _, f := range []struct {
		name string
		v    *[]string
		dst  *string
	}{
		{FieldGenres, edit.Genres, &o.GenresJSON},
		{FieldStudios, edit.Studios, &o.StudiosJSON},
	} {
		if f.v == nil {
			continue
		}
		list, err := cleanStringList(f.name, *f.v)
		if err != nil {
			return store.SeriesOverride{}, "", err
		}
		b, _ := json.Marshal(list)
		*f.dst = string(b)
		edited = append(edited, f.name)
	}
	if edit.Year != nil {
		y, err := validYear(*edit.Year)
		if err != nil {
			return store.SeriesOverride{}, "", err
		}
		o.Year = y
		edited = append(edited, FieldYear)
	}
	if edit.Rating != nil {
		if r := *edit.Rating; r < 0 || r > 10 {
			return store.SeriesOverride{}, "", fmt.Errorf("%w: rating must be between 0 and 10", ErrInvalidMetadata)
		}
		o.Rating = *edit.Rating
		edited = append(edited, FieldRating)
	}
	if edit.Cast != nil {
		// Headshots come from the cast shown now: the locked cast, else the episodes'.
		existing := o.CastJSON
		if !o.Locked(FieldCast) {
			existing = episodesCastJSON(eps)
		}
		tmdbID := majorityTMDBID(eps)
		if tmdbID == "" {
			tmdbID = o.TMDBID
		}
		if o.CastJSON, err = s.buildCastJSON(ctx, *edit.Cast, existing, "tv", tmdbID); err != nil {
			return store.SeriesOverride{}, "", err
		}
		edited = append(edited, FieldCast)
	}

	locks := append(append([]string(nil), o.LockedFields...), edited...)
	if edit.LockedFields != nil {
		locks = *edit.LockedFields
	}
	if _, err := normalizeFieldList(locks, SeriesLockableFields); err != nil {
		return store.SeriesOverride{}, "", err
	}
	if o.LockedFields, err = normalizeFieldList(keepImageLocks(locks, o.LockedFields), SeriesLockableFields); err != nil {
		return store.SeriesOverride{}, "", err
	}
	// A field locked without a value keeps what is shown now. The override may still hold a
	// value from an earlier lock, so it is always replaced.
	var shown *SeriesShown
	for _, f := range o.LockedFields {
		if hasLock(lockedBefore, f) || hasLock(edited, f) {
			continue
		}
		if shown == nil {
			v := s.ShownSeriesFields(ctx, eps)
			shown = &v
		}
		keepShownValue(&o, f, *shown)
	}
	titleLocked := o.Locked(FieldTitle)
	if titleLocked && o.Title == "" {
		o.Title = current // locking the title as it is now
	}

	target := current
	switch {
	case titleLocked:
		target = o.Title
		if !wasTitleLocked && o.BaseTitle == "" {
			o.BaseTitle = current
		}
	case wasTitleLocked:
		// Unlocking: go back to the title from before the lock, unless another series took it.
		if o.BaseTitle != "" && !strings.EqualFold(o.BaseTitle, current) {
			if other, err := s.seriesTitleConflict(ctx, libraryID, o.BaseTitle, current); err != nil {
				return store.SeriesOverride{}, "", err
			} else if other == "" {
				target = o.BaseTitle
			}
		}
		o.BaseTitle, o.Title = "", ""
	}
	if !strings.EqualFold(target, current) {
		if other, err := s.seriesTitleConflict(ctx, libraryID, target, current); err != nil {
			return store.SeriesOverride{}, "", err
		} else if other != "" {
			return store.SeriesOverride{}, "", seriesTitleConflictError{title: target, other: other}
		}
	}

	// The old and new titles both identify this show from now on, so re-parsed filenames
	// (force re-scans) and new episodes under either spelling keep merging into it.
	o.Aliases = append(o.Aliases, store.NormalizeSeriesKey(current), store.NormalizeSeriesKey(target))
	if o.BaseTitle != "" {
		o.Aliases = append(o.Aliases, store.NormalizeSeriesKey(o.BaseTitle))
	}
	o.SeriesTitle = target
	// An override left behind by a series whose episodes are gone may still hold the title.
	if err := s.store.DetachSeriesOverride(ctx, libraryID, target, o.ID); err != nil {
		return store.SeriesOverride{}, "", err
	}

	if len(o.LockedFields) == 0 {
		if exists {
			if err := s.store.DeleteSeriesOverride(ctx, o.ID); err != nil {
				return store.SeriesOverride{}, "", err
			}
		}
		o = store.SeriesOverride{}
	} else if o, err = s.store.SaveSeriesOverride(ctx, o); err != nil {
		return store.SeriesOverride{}, "", err
	}
	if target != current {
		if _, err := s.store.RenameSeriesEpisodes(ctx, libraryID, current, target); err != nil {
			return store.SeriesOverride{}, "", err
		}
	}
	if _, err := s.store.CanonicalizeSeriesTitles(ctx, libraryID); err != nil {
		return store.SeriesOverride{}, "", err
	}
	final, err := s.seriesTitleOfItem(ctx, eps[0].Item.ID, target)
	if err != nil {
		return store.SeriesOverride{}, "", err
	}
	if o.ID != "" {
		if got, ok, err := s.GetSeriesOverride(ctx, libraryID, final); err == nil && ok {
			o = got
		}
	}
	return o, final, nil
}

// seriesTitleConflict returns the title of another series in the library (not current) whose
// title normalises (store.NormalizeSeriesKey) to the same key as title, or "" when there is none.
func (s *Service) seriesTitleConflict(ctx context.Context, libraryID, title, current string) (string, error) {
	key := store.NormalizeSeriesKey(title)
	list, err := s.store.ListSeries(ctx, libraryID, "", "", nil, false)
	if err != nil {
		return "", err
	}
	for _, ss := range list {
		if strings.EqualFold(ss.Title, current) {
			continue
		}
		if strings.EqualFold(ss.Title, title) || store.NormalizeSeriesKey(ss.Title) == key {
			return ss.Title, nil
		}
	}
	return "", nil
}

func (s *Service) seriesTitleOfItem(ctx context.Context, itemID, fallback string) (string, error) {
	it, err := s.store.GetMediaItem(ctx, itemID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return fallback, nil
		}
		return "", err
	}
	if it.SeriesTitle == "" {
		return fallback, nil
	}
	return it.SeriesTitle, nil
}

// syncSeriesOverrideAfterRefresh lets an override follow its episodes through a series
// refresh or identify: it takes their new TMDB ID and learns their new title.
func (s *Service) syncSeriesOverrideAfterRefresh(ctx context.Context, o store.SeriesOverride, itemIDs []string) error {
	var eps []store.EpisodeWithProgress
	for _, id := range itemIDs {
		it, err := s.store.GetMediaItem(ctx, id)
		if err != nil {
			continue
		}
		eps = append(eps, store.EpisodeWithProgress{Item: it})
		o.Aliases = append(o.Aliases, store.NormalizeSeriesKey(it.SeriesTitle))
	}
	if id := majorityTMDBID(eps); id != "" {
		o.TMDBID = id
	}
	_, err := s.store.SaveSeriesOverride(ctx, o)
	return err
}

func majorityTMDBID(eps []store.EpisodeWithProgress) string {
	counts := make(map[string]int)
	for _, ep := range eps {
		if id := strings.TrimSpace(ep.Item.TMDBID); id != "" {
			counts[id]++
		}
	}
	best, bestN := "", 0
	ids := make([]string, 0, len(counts))
	for id := range counts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if counts[id] > bestN {
			best, bestN = id, counts[id]
		}
	}
	return best
}
