package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

// DefaultKidsMaxContentRating is applied when an admin creates or converts a Kids
// profile without specifying an explicit max_content_rating.
const DefaultKidsMaxContentRating = "PG"

// Canonical max_content_rating tier levels (ascending permissiveness).
const (
	RatingTierG    = 1
	RatingTierPG   = 2
	RatingTierPG13 = 3
	RatingTierR    = 4
	RatingTierNC17 = 5
)

// ratingTierEntries lists every recognized US movie/TV rating grouped by tier.
var ratingTierEntries = []struct {
	tier      int
	canonical string
	ratings   []string
}{
	{tier: RatingTierG, canonical: "G", ratings: []string{"G", "TV-Y", "TV-Y7", "TV-Y7-FV", "TV-G"}},
	{tier: RatingTierPG, canonical: "PG", ratings: []string{"PG", "TV-PG"}},
	{tier: RatingTierPG13, canonical: "PG-13", ratings: []string{"PG-13", "PG13", "TV-14"}},
	{tier: RatingTierR, canonical: "R", ratings: []string{"R", "TV-MA"}},
	{tier: RatingTierNC17, canonical: "NC-17", ratings: []string{"NC-17", "NC17"}},
}

var ratingToTier map[string]int
var tierToCanonical map[int]string

func init() {
	ratingToTier = make(map[string]int, 16)
	tierToCanonical = make(map[int]string, len(ratingTierEntries))
	for _, e := range ratingTierEntries {
		tierToCanonical[e.tier] = e.canonical
		for _, r := range e.ratings {
			ratingToTier[r] = e.tier
		}
	}
}

// ContentRatingTier maps a US movie or TV content rating string to its numeric
// maturity tier (1=G .. 5=NC-17). Unrated, empty, or unrecognized ratings return (0, false).
func ContentRatingTier(rating string) (int, bool) {
	norm := strings.ToUpper(strings.TrimSpace(rating))
	if norm == "" {
		return 0, false
	}
	tier, ok := ratingToTier[norm]
	return tier, ok
}

// NormalizeMaxContentRating validates and canonicalizes a max_content_rating value.
// Empty string means unrestricted and returns ("", true). Recognized US movie/TV
// ratings map to their canonical tier label ("G", "PG", "PG-13", "R", "NC-17").
func NormalizeMaxContentRating(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", true
	}
	tier, ok := ContentRatingTier(trimmed)
	if !ok {
		return "", false
	}
	return tierToCanonical[tier], true
}

// AllowedContentRatings returns all upper-case US movie/TV rating strings permitted
// under maxRating, and whether a rating restriction is active.
// When maxRating is empty, returns (nil, false) (unrestricted).
// When maxRating is unrecognized, returns an empty slice and true (fail-closed).
func AllowedContentRatings(maxRating string) ([]string, bool) {
	trimmed := strings.TrimSpace(maxRating)
	if trimmed == "" {
		return nil, false
	}
	maxTier, ok := ContentRatingTier(trimmed)
	if !ok {
		return []string{}, true
	}
	var allowed []string
	for _, e := range ratingTierEntries {
		if e.tier <= maxTier {
			allowed = append(allowed, e.ratings...)
		}
	}
	return allowed, true
}

// IsContentRatingAllowed reports whether an item with itemRating is visible and playable
// under maxRating. When maxRating is empty, all items (including unrated) are allowed.
// When maxRating is set, unrated or unknown items are denied (fail-closed).
func IsContentRatingAllowed(itemRating, maxRating string) bool {
	if strings.TrimSpace(maxRating) == "" {
		return true
	}
	maxTier, ok := ContentRatingTier(maxRating)
	if !ok {
		return false
	}
	itemTier, ok := ContentRatingTier(itemRating)
	if !ok {
		return false
	}
	return itemTier <= maxTier
}

// IsContentRatingCapWithin reports whether childCap is at least as restrictive as ownerCap.
// An empty cap means unrestricted: if ownerCap is empty, any childCap is allowed; if ownerCap
// is non-empty, an empty childCap is rejected and childCap must have tier <= ownerCap's tier.
func IsContentRatingCapWithin(childCap, ownerCap string) bool {
	ownerCap = strings.TrimSpace(ownerCap)
	if ownerCap == "" {
		return true
	}
	childCap = strings.TrimSpace(childCap)
	if childCap == "" {
		return false
	}
	ownerTier, okOwner := ContentRatingTier(ownerCap)
	childTier, okChild := ContentRatingTier(childCap)
	if !okOwner || !okChild {
		return false
	}
	return childTier <= ownerTier
}

// StricterContentRating returns the more restrictive of two normalized rating caps.
// Empty string means unrestricted.
func StricterContentRating(a, b string) string {
	a = strings.TrimSpace(a)
	b = strings.TrimSpace(b)
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	ta, okA := ContentRatingTier(a)
	tb, okB := ContentRatingTier(b)
	if !okA {
		return b
	}
	if !okB {
		return a
	}
	if ta <= tb {
		return tierToCanonical[ta]
	}
	return tierToCanonical[tb]
}

// contentRatingSQLClause builds a SQL predicate enforcing maxRating on column.
// Returns ("", nil) when no restriction is active.
func contentRatingSQLClause(column, maxRating string) (string, []any) {
	allowed, restricted := AllowedContentRatings(maxRating)
	if !restricted {
		return "", nil
	}
	if len(allowed) == 0 {
		return "1 = 0", nil
	}
	placeholders := make([]string, len(allowed))
	args := make([]any, len(allowed))
	for i, r := range allowed {
		placeholders[i] = "?"
		args[i] = r
	}
	return "UPPER(TRIM(" + column + ")) IN (" + strings.Join(placeholders, ",") + ")", args
}

// effectiveContentRatingExpr is the SQL expression for an item's effective content rating, the
// one parental controls judge: for an episode whose series has an admin-locked content_rating
// override, the override's value (as on the series list and detail); otherwise the item's own
// column. alias names the media_items table in the query ("m", or "media_items" when unaliased).
func effectiveContentRatingExpr(alias string) string {
	return `COALESCE((SELECT ecr.content_rating FROM series_overrides ecr
		WHERE ` + alias + `.kind = 'episode'
		  AND ecr.library_id = ` + alias + `.library_id
		  AND ecr.series_title = ` + alias + `.series_title COLLATE NOCASE
		  AND instr(ecr.locked_fields, '"content_rating"') > 0
		LIMIT 1), ` + alias + `.content_rating)`
}

// EffectiveContentRating returns item's effective content rating (see effectiveContentRatingExpr).
func (s *Store) EffectiveContentRating(ctx context.Context, item MediaItem) (string, error) {
	if item.Kind != "episode" || item.SeriesTitle == "" {
		return item.ContentRating, nil
	}
	var rating string
	err := s.reader.QueryRowContext(ctx, `
		SELECT content_rating FROM series_overrides
		WHERE library_id = ? AND series_title = ? COLLATE NOCASE
		  AND instr(locked_fields, '"content_rating"') > 0
		LIMIT 1
	`, item.LibraryID, item.SeriesTitle).Scan(&rating)
	if errors.Is(err, sql.ErrNoRows) {
		return item.ContentRating, nil
	}
	if err != nil {
		return "", err
	}
	return rating, nil
}

// CanUserAccessItemRating reports whether user's content-rating cap permits item, judged by its
// effective rating. Users without a cap skip the lookup.
func (s *Store) CanUserAccessItemRating(ctx context.Context, user User, item MediaItem) (bool, error) {
	if user.EffectiveMaxContentRating() == "" {
		return true, nil
	}
	rating, err := s.EffectiveContentRating(ctx, item)
	if err != nil {
		return false, err
	}
	return user.CanAccessContentRating(rating), nil
}
