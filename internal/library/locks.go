package library

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// ErrInvalidMetadata reports an unacceptable metadata edit (unknown field, bad value).
var ErrInvalidMetadata = errors.New("invalid metadata edit")

// Lockable metadata fields. A locked field keeps its stored value through scans (including
// force re-scans and backfill) and single-item or series refreshes, so admins can correct
// titles TMDB gets wrong or fill in titles TMDB does not know.
const (
	FieldTitle         = "title"
	FieldSortTitle     = "sort_title"
	FieldOriginalTitle = "original_title"
	FieldYear          = "year"
	FieldOverview      = "overview"
	FieldTagline       = "tagline"
	FieldRating        = "rating"
	FieldContentRating = "content_rating"
	FieldReleaseDate   = "release_date"
	FieldGenres        = "genres"
	FieldStudios       = "studios"
	FieldDirectors     = "directors"
	FieldWriters       = "writers"
	FieldCast          = "cast"
	FieldEdition       = "edition"
	// FieldPoster / FieldBackdrop lock chosen or uploaded artwork. Only the images endpoints set
	// or clear them; a metadata edit keeps them as they are.
	FieldPoster   = "poster"
	FieldBackdrop = "backdrop"
)

// LockableFields lists every field name accepted in locked_fields, in display order.
var LockableFields = []string{
	FieldTitle, FieldSortTitle, FieldOriginalTitle, FieldYear, FieldOverview, FieldTagline,
	FieldRating, FieldContentRating, FieldReleaseDate, FieldGenres, FieldStudios,
	FieldDirectors, FieldWriters, FieldCast, FieldEdition, FieldPoster, FieldBackdrop,
}

// imageLockFields are the locks the images endpoints own.
var imageLockFields = []string{FieldPoster, FieldBackdrop}

// keepImageLocks replaces the image locks in next with those in prev, so metadata edits (which
// send their own lock list) never add or drop an image lock.
func keepImageLocks(next, prev []string) []string {
	out := make([]string, 0, len(next)+2)
	for _, f := range next {
		if !hasLock(imageLockFields, strings.ToLower(strings.TrimSpace(f))) {
			out = append(out, f)
		}
	}
	for _, f := range prev {
		if hasLock(imageLockFields, f) {
			out = append(out, f)
		}
	}
	return out
}

// CastEdit is one cast member in a metadata edit.
type CastEdit struct {
	Name string
	Role string
}

// buildCastJSON validates an edited cast list, keeps each existing member's TMDB headshot
// (matched by name) so photos survive edits, and looks up headshots for the other names on
// TMDB (see fillCastPhotos).
func (s *Service) buildCastJSON(ctx context.Context, edit []CastEdit, existingJSON, mediaType, tmdbID string) (string, error) {
	if len(edit) > 100 {
		return "", fmt.Errorf("%w: cast has more than 100 entries", ErrInvalidMetadata)
	}
	var existing []metadata.CreditPerson
	if existingJSON != "" && existingJSON != "[]" {
		_ = json.Unmarshal([]byte(existingJSON), &existing)
	}
	photos := make(map[string]string, len(existing))
	for _, p := range existing {
		if p.ProfilePath != "" {
			photos[strings.ToLower(strings.TrimSpace(p.Name))] = p.ProfilePath
		}
	}
	out := make([]metadata.CreditPerson, 0, len(edit))
	seen := make(map[string]struct{}, len(edit))
	for _, c := range edit {
		name, role := strings.TrimSpace(c.Name), strings.TrimSpace(c.Role)
		if name == "" {
			continue
		}
		if len([]rune(name)) > 100 || len([]rune(role)) > 200 {
			return "", fmt.Errorf("%w: cast names are limited to 100 characters and roles to 200", ErrInvalidMetadata)
		}
		key := strings.ToLower(name) + "\x00" + strings.ToLower(role)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, metadata.CreditPerson{
			Name: name, Role: role, Department: "cast", ProfilePath: photos[strings.ToLower(name)],
		})
	}
	s.fillCastPhotos(ctx, out, mediaType, tmdbID)
	b, err := json.Marshal(out)
	return string(b), err
}

// castPhotoLookupBudget bounds how long a cast save waits on TMDB headshot lookups.
const castPhotoLookupBudget = 8 * time.Second

// fillCastPhotos gives cast members without a headshot one from TMDB when the configured
// enricher can find that exact person (the title's own credits first, then a person search).
// It is best effort: no TMDB, a timeout or an error just leaves those members without a photo.
func (s *Service) fillCastPhotos(ctx context.Context, cast []metadata.CreditPerson, mediaType, tmdbID string) {
	finder, ok := s.enricher.(metadata.PersonPhotoFinder)
	if !ok || finder == nil {
		return
	}
	var names []string
	for _, c := range cast {
		if c.ProfilePath == "" {
			names = append(names, c.Name)
		}
	}
	if len(names) == 0 {
		return
	}
	lookupCtx, cancel := context.WithTimeout(ctx, castPhotoLookupBudget)
	defer cancel()
	found, err := finder.FindPersonPhotos(lookupCtx, names, mediaType, tmdbID)
	if err != nil {
		s.logger.Warn("cast headshot lookup failed", "error", err)
	}
	for i := range cast {
		if cast[i].ProfilePath == "" {
			cast[i].ProfilePath = found[cast[i].Name]
		}
	}
}

// NormalizeLockedFields validates, de-duplicates, and orders an item's locked field list.
func NormalizeLockedFields(fields []string) ([]string, error) {
	return normalizeFieldList(fields, LockableFields)
}

// normalizeFieldList validates fields against allowed, de-duplicates them, and puts them in
// allowed's order.
func normalizeFieldList(fields, allowed []string) ([]string, error) {
	allowedSet := make(map[string]struct{}, len(allowed))
	for _, f := range allowed {
		allowedSet[f] = struct{}{}
	}
	seen := make(map[string]struct{}, len(fields))
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		f = strings.ToLower(strings.TrimSpace(f))
		if _, ok := allowedSet[f]; !ok {
			return nil, fmt.Errorf("%w: %q is not a lockable field", ErrInvalidMetadata, f)
		}
		if _, dup := seen[f]; dup {
			continue
		}
		seen[f] = struct{}{}
		out = append(out, f)
	}
	order := make(map[string]int, len(allowed))
	for i, f := range allowed {
		order[f] = i
	}
	sort.Slice(out, func(i, j int) bool { return order[out[i]] < order[out[j]] })
	return out, nil
}

func hasLock(fields []string, name string) bool {
	for _, f := range fields {
		if f == name {
			return true
		}
	}
	return false
}

// applyLockedFields copies every field locked on src into dst, so freshly parsed, probed, or
// enriched metadata never replaces an admin's edit. dst keeps src's lock list.
func applyLockedFields(dst *store.MediaItem, src store.MediaItem) {
	locks := src.LockedFields
	dst.LockedFields = locks
	if len(locks) == 0 {
		return
	}
	for _, f := range locks {
		switch f {
		case FieldTitle:
			dst.Title = src.Title
		case FieldSortTitle:
			dst.SortTitle = src.SortTitle
		case FieldOriginalTitle:
			dst.OriginalTitle = src.OriginalTitle
		case FieldYear:
			dst.Year = src.Year
		case FieldOverview:
			dst.Overview = src.Overview
		case FieldTagline:
			dst.Tagline = src.Tagline
		case FieldRating:
			dst.Rating = src.Rating
			dst.RatingVotes = src.RatingVotes
		case FieldContentRating:
			dst.ContentRating = src.ContentRating
		case FieldReleaseDate:
			dst.ReleaseDate = src.ReleaseDate
		case FieldGenres:
			dst.GenresJSON = src.GenresJSON
		case FieldStudios:
			dst.StudiosJSON = src.StudiosJSON
		case FieldDirectors:
			dst.DirectorsJSON = src.DirectorsJSON
		case FieldWriters:
			dst.WritersJSON = src.WritersJSON
		case FieldCast:
			dst.CastJSON = src.CastJSON
		case FieldEdition:
			dst.Edition = src.Edition
		case FieldPoster:
			dst.PosterPath = src.PosterPath
		case FieldBackdrop:
			dst.BackdropPath = src.BackdropPath
		}
	}
	// A locked title drives the sort title unless that is locked separately.
	if hasLock(locks, FieldTitle) && !hasLock(locks, FieldSortTitle) {
		dst.SortTitle = makeSortTitle(dst.Title)
	}
}

// MetadataEdit is an admin's change to an item's descriptive metadata. Nil fields are left
// alone. Every field set here is locked, unless LockedFields is given, which then replaces the
// item's lock list as is (so it can also unlock fields).
type MetadataEdit struct {
	Title         *string
	SortTitle     *string
	OriginalTitle *string
	Year          *int // 0 clears
	Overview      *string
	Tagline       *string
	Rating        *float64
	ContentRating *string
	ReleaseDate   *string // YYYY-MM-DD, or "" to clear
	Genres        *[]string
	Studios       *[]string
	Directors     *[]string
	Writers       *[]string
	Cast          *[]CastEdit
	Edition       *string
	LockedFields  *[]string
}

// UpdateItemMetadata applies an admin metadata edit to one item and locks the edited fields.
func (s *Service) UpdateItemMetadata(ctx context.Context, itemID string, edit MetadataEdit) (store.MediaItem, error) {
	item, err := s.GetItem(ctx, itemID)
	if err != nil {
		return store.MediaItem{}, err
	}
	var edited []string
	setText := func(field string, v *string, dst *string, maxLen int, required bool) error {
		if v == nil {
			return nil
		}
		t := strings.TrimSpace(*v)
		if required && t == "" {
			return fmt.Errorf("%w: %s cannot be empty", ErrInvalidMetadata, field)
		}
		if len([]rune(t)) > maxLen {
			return fmt.Errorf("%w: %s is longer than %d characters", ErrInvalidMetadata, field, maxLen)
		}
		*dst = t
		edited = append(edited, field)
		return nil
	}
	setList := func(field string, v *[]string, dst *string) error {
		if v == nil {
			return nil
		}
		list, err := cleanStringList(field, *v)
		if err != nil {
			return err
		}
		b, err := json.Marshal(list)
		if err != nil {
			return err
		}
		*dst = string(b)
		edited = append(edited, field)
		return nil
	}

	for _, step := range []func() error{
		func() error { return setText(FieldTitle, edit.Title, &item.Title, 300, true) },
		func() error { return setText(FieldSortTitle, edit.SortTitle, &item.SortTitle, 300, false) },
		func() error { return setText(FieldOriginalTitle, edit.OriginalTitle, &item.OriginalTitle, 300, false) },
		func() error { return setText(FieldOverview, edit.Overview, &item.Overview, 10000, false) },
		func() error { return setText(FieldTagline, edit.Tagline, &item.Tagline, 500, false) },
		func() error { return setText(FieldContentRating, edit.ContentRating, &item.ContentRating, 32, false) },
		func() error { return setText(FieldEdition, edit.Edition, &item.Edition, 100, false) },
		func() error { return setList(FieldGenres, edit.Genres, &item.GenresJSON) },
		func() error { return setList(FieldStudios, edit.Studios, &item.StudiosJSON) },
		func() error { return setList(FieldDirectors, edit.Directors, &item.DirectorsJSON) },
		func() error { return setList(FieldWriters, edit.Writers, &item.WritersJSON) },
	} {
		if err := step(); err != nil {
			return store.MediaItem{}, err
		}
	}
	if edit.Year != nil {
		y, err := validYear(*edit.Year)
		if err != nil {
			return store.MediaItem{}, err
		}
		item.Year = y
		edited = append(edited, FieldYear)
	}
	if edit.Rating != nil {
		r := *edit.Rating
		if r < 0 || r > 10 {
			return store.MediaItem{}, fmt.Errorf("%w: rating must be between 0 and 10", ErrInvalidMetadata)
		}
		item.Rating = r
		edited = append(edited, FieldRating)
	}
	if edit.ReleaseDate != nil {
		d := strings.TrimSpace(*edit.ReleaseDate)
		if d != "" {
			if _, err := time.Parse("2006-01-02", d); err != nil {
				return store.MediaItem{}, fmt.Errorf("%w: release_date must be YYYY-MM-DD", ErrInvalidMetadata)
			}
		}
		item.ReleaseDate = d
		edited = append(edited, FieldReleaseDate)
	}
	if edit.Cast != nil {
		mediaType := "movie"
		if item.Kind == "episode" {
			mediaType = "tv"
		}
		if item.CastJSON, err = s.buildCastJSON(ctx, *edit.Cast, item.CastJSON, mediaType, item.TMDBID); err != nil {
			return store.MediaItem{}, err
		}
		edited = append(edited, FieldCast)
	}
	// A new title without an explicit sort title gets a matching one.
	if edit.Title != nil && edit.SortTitle == nil {
		item.SortTitle = makeSortTitle(item.Title)
	}
	if strings.TrimSpace(item.SortTitle) == "" {
		item.SortTitle = makeSortTitle(item.Title)
	}

	locks := append(append([]string(nil), item.LockedFields...), edited...)
	if edit.LockedFields != nil {
		locks = *edit.LockedFields
	}
	if _, err := NormalizeLockedFields(locks); err != nil {
		return store.MediaItem{}, err
	}
	if item.LockedFields, err = NormalizeLockedFields(keepImageLocks(locks, item.LockedFields)); err != nil {
		return store.MediaItem{}, err
	}

	item.VersionGroupKey = store.ComputeVersionGroupKey(item)

	if err := s.store.UpdateMediaItemMetadata(ctx, item); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.MediaItem{}, ErrNotFound
		}
		return store.MediaItem{}, err
	}
	return s.GetItem(ctx, item.ID)
}

// validYear accepts 1880–2200, or 0 to clear the year (nil).
func validYear(y int) (*int, error) {
	switch {
	case y == 0:
		return nil, nil
	case y < 1880 || y > 2200:
		return nil, fmt.Errorf("%w: year must be between 1880 and 2200, or 0 to clear", ErrInvalidMetadata)
	default:
		return &y, nil
	}
}

func cleanStringList(field string, in []string) ([]string, error) {
	if len(in) > 50 {
		return nil, fmt.Errorf("%w: %s has more than 50 entries", ErrInvalidMetadata, field)
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" {
			continue
		}
		if len([]rune(v)) > 100 {
			return nil, fmt.Errorf("%w: %s entries are limited to 100 characters", ErrInvalidMetadata, field)
		}
		key := strings.ToLower(v)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, v)
	}
	return out, nil
}
