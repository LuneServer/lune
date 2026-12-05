package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// CollectionsConfigSettingKey is the server_settings key storing CollectionsConfig JSON.
const CollectionsConfigSettingKey = "collections_config"

// CollectionsConfig holds server-wide Collections feature settings.
// Collections are OFF by default; when enabled, TMDB movie collections sync automatically
// unless AutoTMDBCollections is turned off.
type CollectionsConfig struct {
	Enabled             bool `json:"enabled"`
	AutoTMDBCollections bool `json:"auto_tmdb_collections"`
}

// DefaultCollectionsConfig returns the default Collections configuration (off by default,
// auto TMDB collections enabled once the feature is turned on).
func DefaultCollectionsConfig() CollectionsConfig {
	return CollectionsConfig{
		Enabled:             false,
		AutoTMDBCollections: true,
	}
}

// Collection represents a manual or TMDB-synced collection of media items.
type Collection struct {
	ID                   string
	Name                 string
	SortName             string
	Overview             string
	PosterPath           string
	BackdropPath         string
	TMDBCollectionID     *int
	Source               string // "manual" | "tmdb"
	CreatedBy            string
	ItemCount            int
	FallbackPosterItemID string
	FallbackPosterPath   string
	CreatedAt            time.Time
	UpdatedAt            time.Time
}

// GetCollectionsConfig loads the persisted CollectionsConfig from server_settings,
// falling back to DefaultCollectionsConfig if unset or malformed.
func (s *Store) GetCollectionsConfig(ctx context.Context) (CollectionsConfig, error) {
	cfg := DefaultCollectionsConfig()
	if s == nil {
		return cfg, nil
	}
	raw, err := s.GetSetting(ctx, CollectionsConfigSettingKey)
	if err != nil {
		if errors.Is(err, ErrNotFound) {
			return cfg, nil
		}
		return cfg, err
	}
	if strings.TrimSpace(raw) == "" {
		return cfg, nil
	}
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return DefaultCollectionsConfig(), nil
	}
	return cfg, nil
}

// SaveCollectionsConfig persists CollectionsConfig into server_settings.
func (s *Store) SaveCollectionsConfig(ctx context.Context, cfg CollectionsConfig) error {
	b, err := json.Marshal(cfg)
	if err != nil {
		return fmt.Errorf("marshal collections config: %w", err)
	}
	return s.SetSetting(ctx, CollectionsConfigSettingKey, string(b))
}

// IsCollectionsEnabled reports whether the Collections feature is currently enabled.
func (s *Store) IsCollectionsEnabled(ctx context.Context) bool {
	if s == nil {
		return false
	}
	cfg, err := s.GetCollectionsConfig(ctx)
	return err == nil && cfg.Enabled
}

// makeCollectionSortName derives a sort name when none is explicitly provided.
func makeCollectionSortName(name string) string {
	n := strings.TrimSpace(name)
	lower := strings.ToLower(n)
	for _, prefix := range []string{"the ", "a ", "an "} {
		if strings.HasPrefix(lower, prefix) && len(n) > len(prefix) {
			return strings.TrimSpace(n[len(prefix):])
		}
	}
	return n
}

// CreateCollection inserts a new manual (or explicit) collection.
func (s *Store) CreateCollection(ctx context.Context, c Collection) (Collection, error) {
	now := time.Now().UTC()
	if c.ID == "" {
		c.ID = uuid.NewString()
	}
	c.Name = strings.TrimSpace(c.Name)
	if c.SortName == "" {
		c.SortName = makeCollectionSortName(c.Name)
	}
	if c.Source == "" {
		c.Source = "manual"
	}
	c.CreatedAt = now
	c.UpdatedAt = now

	var tmdbID any
	if c.TMDBCollectionID != nil && *c.TMDBCollectionID > 0 {
		tmdbID = *c.TMDBCollectionID
	}

	_, err := s.db.ExecContext(ctx, `
		INSERT INTO collections (
			id, name, sort_name, overview, poster_path, backdrop_path,
			tmdb_collection_id, source, created_by, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		c.ID, c.Name, c.SortName, c.Overview, c.PosterPath, c.BackdropPath,
		tmdbID, c.Source, c.CreatedBy, formatTime(c.CreatedAt), formatTime(c.UpdatedAt),
	)
	if err != nil {
		return Collection{}, fmt.Errorf("create collection: %w", err)
	}
	return c, nil
}

// UpsertTMDBCollection finds or creates a TMDB-sourced collection by its TMDB collection ID.
// Existing admin edits (name/overview) are preserved; empty artwork paths are filled when available.
func (s *Store) UpsertTMDBCollection(ctx context.Context, tmdbID int, name, posterPath, backdropPath string) (Collection, error) {
	if tmdbID <= 0 || strings.TrimSpace(name) == "" {
		return Collection{}, fmt.Errorf("invalid tmdb collection metadata")
	}
	name = strings.TrimSpace(name)
	now := time.Now().UTC()
	nowStr := formatTime(now)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Collection{}, fmt.Errorf("begin upsert tmdb collection tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	row := tx.QueryRowContext(ctx, `
		SELECT id, name, sort_name, overview, poster_path, backdrop_path,
		       tmdb_collection_id, source, created_by, created_at, updated_at
		FROM collections
		WHERE tmdb_collection_id = ?`, tmdbID)
	existing, err := scanCollectionRow(row)
	if err == nil {
		needUpdate := false
		if existing.PosterPath == "" && posterPath != "" {
			existing.PosterPath = posterPath
			needUpdate = true
		}
		if existing.BackdropPath == "" && backdropPath != "" {
			existing.BackdropPath = backdropPath
			needUpdate = true
		}
		if needUpdate {
			existing.UpdatedAt = now
			if _, err := tx.ExecContext(ctx, `
				UPDATE collections SET poster_path = ?, backdrop_path = ?, updated_at = ? WHERE id = ?`,
				existing.PosterPath, existing.BackdropPath, nowStr, existing.ID,
			); err != nil {
				return Collection{}, fmt.Errorf("update tmdb collection artwork: %w", err)
			}
		}
		if err := tx.Commit(); err != nil {
			return Collection{}, err
		}
		return existing, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return Collection{}, err
	}

	tid := tmdbID
	created := Collection{
		ID:               uuid.NewString(),
		Name:             name,
		SortName:         makeCollectionSortName(name),
		PosterPath:       posterPath,
		BackdropPath:     backdropPath,
		TMDBCollectionID: &tid,
		Source:           "tmdb",
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO collections (
			id, name, sort_name, overview, poster_path, backdrop_path,
			tmdb_collection_id, source, created_by, created_at, updated_at
		) VALUES (?, ?, ?, '', ?, ?, ?, 'tmdb', '', ?, ?)`,
		created.ID, created.Name, created.SortName, created.PosterPath, created.BackdropPath,
		tmdbID, nowStr, nowStr,
	); err != nil {
		return Collection{}, fmt.Errorf("insert tmdb collection: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Collection{}, err
	}
	return created, nil
}

// GetCollection fetches a single collection by ID.
func (s *Store) GetCollection(ctx context.Context, id string) (Collection, error) {
	row := s.reader.QueryRowContext(ctx, `
		SELECT id, name, sort_name, overview, poster_path, backdrop_path,
		       tmdb_collection_id, source, created_by, created_at, updated_at
		FROM collections
		WHERE id = ?`, id)
	return scanCollectionRow(row)
}

// UpdateCollection updates mutable metadata on a collection.
func (s *Store) UpdateCollection(ctx context.Context, id string, name, sortName, overview *string) (Collection, error) {
	existing, err := s.GetCollection(ctx, id)
	if err != nil {
		return Collection{}, err
	}
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed != "" {
			existing.Name = trimmed
			if sortName == nil {
				existing.SortName = makeCollectionSortName(trimmed)
			}
		}
	}
	if sortName != nil {
		trimmed := strings.TrimSpace(*sortName)
		if trimmed == "" {
			existing.SortName = makeCollectionSortName(existing.Name)
		} else {
			existing.SortName = trimmed
		}
	}
	if overview != nil {
		existing.Overview = strings.TrimSpace(*overview)
	}
	existing.UpdatedAt = time.Now().UTC()

	res, err := s.db.ExecContext(ctx, `
		UPDATE collections
		SET name = ?, sort_name = ?, overview = ?, updated_at = ?
		WHERE id = ?`,
		existing.Name, existing.SortName, existing.Overview, formatTime(existing.UpdatedAt), id,
	)
	if err != nil {
		return Collection{}, fmt.Errorf("update collection: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return Collection{}, ErrNotFound
	}
	return existing, nil
}

// DeleteCollection deletes a collection and cascades its membership rows.
func (s *Store) DeleteCollection(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM collections WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete collection: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// AddItemsToCollection adds one or more media item IDs to a collection, appending after the
// current max position and ignoring items already in the collection.
func (s *Store) AddItemsToCollection(ctx context.Context, collectionID string, itemIDs []string) error {
	if len(itemIDs) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin add collection items tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM collections WHERE id = ?`, collectionID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	var maxPos sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT MAX(position) FROM collection_items WHERE collection_id = ?`, collectionID).Scan(&maxPos); err != nil {
		return err
	}
	nextPos := 0
	if maxPos.Valid {
		nextPos = int(maxPos.Int64) + 1
	}

	nowStr := formatTime(time.Now().UTC())
	stmt, err := tx.PrepareContext(ctx, `
		INSERT OR IGNORE INTO collection_items (collection_id, media_item_id, position, added_at)
		VALUES (?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, itemID := range itemIDs {
		itemID = strings.TrimSpace(itemID)
		if itemID == "" {
			continue
		}
		res, err := stmt.ExecContext(ctx, collectionID, itemID, nextPos, nowStr)
		if err != nil {
			return fmt.Errorf("insert collection item %s: %w", itemID, err)
		}
		if n, _ := res.RowsAffected(); n > 0 {
			nextPos++
		}
	}

	if _, err := tx.ExecContext(ctx, `UPDATE collections SET updated_at = ? WHERE id = ?`, nowStr, collectionID); err != nil {
		return err
	}
	return tx.Commit()
}

// RemoveItemFromCollection removes a single media item from a collection.
func (s *Store) RemoveItemFromCollection(ctx context.Context, collectionID, itemID string) error {
	nowStr := formatTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, `
		DELETE FROM collection_items WHERE collection_id = ? AND media_item_id = ?`,
		collectionID, itemID,
	)
	if err != nil {
		return fmt.Errorf("remove collection item: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	_, _ = s.db.ExecContext(ctx, `UPDATE collections SET updated_at = ? WHERE id = ?`, nowStr, collectionID)
	return nil
}

// ReorderCollectionItems updates the position of items in a collection to match itemIDs.
// Any existing items not listed in itemIDs keep their relative order after the listed ones.
// It sets custom_order, so a TMDB collection keeps this order instead of release-date order.
func (s *Store) ReorderCollectionItems(ctx context.Context, collectionID string, itemIDs []string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin reorder collection tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM collections WHERE id = ?`, collectionID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	stmt, err := tx.PrepareContext(ctx, `
		UPDATE collection_items SET position = ? WHERE collection_id = ? AND media_item_id = ?`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	pos := 0
	seen := make(map[string]struct{}, len(itemIDs))
	for _, id := range itemIDs {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		res, err := stmt.ExecContext(ctx, pos, collectionID, id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			pos++
		}
	}

	// Push any remaining items in the collection after the explicitly ordered ones, in the
	// order they were shown before this reorder.
	rows, err := tx.QueryContext(ctx, `
		SELECT ci.media_item_id FROM collection_items ci
		INNER JOIN collections c ON c.id = ci.collection_id
		INNER JOIN media_items m ON m.id = ci.media_item_id
		WHERE ci.collection_id = ?
		ORDER BY `+collectionItemOrder, collectionID)
	if err != nil {
		return err
	}
	var tail []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		if _, ok := seen[id]; !ok {
			tail = append(tail, id)
		}
	}
	_ = rows.Close()
	for _, id := range tail {
		if _, err := stmt.ExecContext(ctx, pos, collectionID, id); err != nil {
			return err
		}
		pos++
	}

	nowStr := formatTime(time.Now().UTC())
	if _, err := tx.ExecContext(ctx, `UPDATE collections SET custom_order = 1, updated_at = ? WHERE id = ?`, nowStr, collectionID); err != nil {
		return err
	}
	return tx.Commit()
}

// ListCollections returns collections visible to the caller, filtered by optional search query,
// library ACLs, and maximum content rating. Restricted users only see collections containing at
// least one accessible item; unrestricted users see all collections.
// distinctTitlesExpr counts the titles in a collection join, so several versions of one film
// (same non-empty version_group_key) count once.
const distinctTitlesExpr = "COUNT(DISTINCT COALESCE(NULLIF(m.version_group_key, ''), m.id))"

// MinTMDBCollectionTitles is how many distinct titles an automatic TMDB collection needs before
// users see it: a "collection" of one film is just that film. Manual collections always show.
const MinTMDBCollectionTitles = 2

// visibleCollectionHaving is the HAVING condition that hides TMDB collections with fewer than
// MinTMDBCollectionTitles titles the caller can see.
var visibleCollectionHaving = fmt.Sprintf("(c.source != 'tmdb' OR %s >= %d)", distinctTitlesExpr, MinTMDBCollectionTitles)

func (s *Store) ListCollections(ctx context.Context, query string, allowedLibraryIDs []string, restrictLibraries bool, limit, offset int, maxContentRating ...string) ([]Collection, int, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	if offset < 0 {
		offset = 0
	}
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []Collection{}, 0, nil
	}
	maxRating := ""
	if len(maxContentRating) > 0 {
		maxRating = maxContentRating[0]
	}

	var (
		joinFilter string
		joinArgs   []any
	)
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			joinArgs = append(joinArgs, id)
		}
		joinFilter = " AND m.library_id IN (" + strings.Join(placeholders, ",") + ")"
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
			joinFilter += " AND " + clause
			joinArgs = append(joinArgs, rArgs...)
		}
	}

	var (
		whereClauses []string
		whereArgs    []any
	)
	if q := strings.TrimSpace(query); q != "" {
		like := "%" + strings.ToLower(q) + "%"
		whereClauses = append(whereClauses, "(LOWER(c.name) LIKE ? OR LOWER(c.overview) LIKE ?)")
		whereArgs = append(whereArgs, like, like)
	}
	whereSQL := ""
	if len(whereClauses) > 0 {
		whereSQL = "WHERE " + strings.Join(whereClauses, " AND ")
	}
	havingSQL := "HAVING " + visibleCollectionHaving
	if restrictLibraries || maxRating != "" {
		havingSQL += " AND COUNT(m.id) > 0"
	}

	countSQL := `
		SELECT COUNT(1) FROM (
			SELECT c.id
			FROM collections c
			LEFT JOIN collection_items ci ON ci.collection_id = c.id
			LEFT JOIN media_items m ON m.id = ci.media_item_id` + joinFilter + `
			` + whereSQL + `
			GROUP BY c.id
			` + havingSQL + `
		)`
	countArgs := append(append([]any{}, joinArgs...), whereArgs...)
	var total int
	if err := s.reader.QueryRowContext(ctx, countSQL, countArgs...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count collections: %w", err)
	}
	if total == 0 {
		return []Collection{}, 0, nil
	}

	listSQL := `
		SELECT c.id, c.name, c.sort_name, c.overview, c.poster_path, c.backdrop_path,
		       c.tmdb_collection_id, c.source, c.created_by, c.created_at, c.updated_at,
		       COUNT(m.id) AS item_count
		FROM collections c
		LEFT JOIN collection_items ci ON ci.collection_id = c.id
		LEFT JOIN media_items m ON m.id = ci.media_item_id` + joinFilter + `
		` + whereSQL + `
		GROUP BY c.id
		` + havingSQL + `
		ORDER BY c.sort_name COLLATE NOCASE ASC, c.name COLLATE NOCASE ASC
		LIMIT ? OFFSET ?`
	listArgs := append(append([]any{}, joinArgs...), whereArgs...)
	listArgs = append(listArgs, limit, offset)

	rows, err := s.reader.QueryContext(ctx, listSQL, listArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("list collections: %w", err)
	}
	defer rows.Close()

	collections := make([]Collection, 0)
	for rows.Next() {
		c, err := scanCollectionWithCountRow(rows)
		if err != nil {
			return nil, 0, err
		}
		collections = append(collections, c)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}

	s.populateCollectionFallbackPosters(ctx, collections, allowedLibraryIDs, restrictLibraries, maxRating)
	return collections, total, nil
}

// collectionReleaseKey is a sortable release key for a collection member: its YYYY-MM-DD
// release date, else its bare year (which sorts before dated titles of that year), else last.
const collectionReleaseKey = `CASE
	WHEN m.release_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*' THEN substr(m.release_date, 1, 10)
	WHEN m.year > 0 THEN printf('%04d', m.year)
	ELSE '9999'
END`

// collectionDateOrdered is true for TMDB collections no admin has reordered: they list their
// titles by release date, so a sequel scanned before the original still sorts after it.
const collectionDateOrdered = `(c.source = 'tmdb' AND c.custom_order = 0)`

// collectionItemOrder orders collection members (needs ci, c and m aliases): TMDB collections
// by release date unless an admin reordered them, manual and reordered ones by position.
const collectionItemOrder = `CASE WHEN ` + collectionDateOrdered + ` THEN 0 ELSE ci.position END ASC,
	CASE WHEN ` + collectionDateOrdered + ` THEN ` + collectionReleaseKey + ` ELSE '' END ASC,
	COALESCE(m.year, 9999) ASC, m.sort_title COLLATE NOCASE ASC, m.title COLLATE NOCASE ASC, m.id ASC`

// ListCollectionItems returns the ACL- and rating-filtered media items belonging to a collection,
// ordered by collectionItemOrder: release date for TMDB collections no admin has reordered,
// otherwise explicit position, then release year, then sort title.
func (s *Store) ListCollectionItems(ctx context.Context, collectionID string, allowedLibraryIDs []string, restrictLibraries bool, maxContentRating ...string) ([]MediaItem, error) {
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []MediaItem{}, nil
	}

	where := []string{"ci.collection_id = ?"}
	args := []any{collectionID}
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		where = append(where, "m.library_id IN ("+strings.Join(placeholders, ",")+")")
	}
	if len(maxContentRating) > 0 && maxContentRating[0] != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxContentRating[0]); clause != "" {
			where = append(where, clause)
			args = append(args, rArgs...)
		}
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT `+mediaItemColumnsM+`
		FROM collection_items ci
		INNER JOIN collections c ON c.id = ci.collection_id
		INNER JOIN media_items m ON m.id = ci.media_item_id
		WHERE `+strings.Join(where, " AND ")+`
		ORDER BY `+collectionItemOrder,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list collection items: %w", err)
	}
	defer rows.Close()

	items := make([]MediaItem, 0)
	for rows.Next() {
		item, err := scanMediaItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// ListCollectionsForItem returns all collections containing mediaItemID, with ACL- and
// rating-filtered item counts for the caller.
func (s *Store) ListCollectionsForItem(ctx context.Context, mediaItemID string, allowedLibraryIDs []string, restrictLibraries bool, maxContentRating ...string) ([]Collection, error) {
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return []Collection{}, nil
	}
	maxRating := ""
	if len(maxContentRating) > 0 {
		maxRating = maxContentRating[0]
	}

	var (
		joinFilter string
		args       []any
	)
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		joinFilter = " AND m.library_id IN (" + strings.Join(placeholders, ",") + ")"
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
			joinFilter += " AND " + clause
			args = append(args, rArgs...)
		}
	}
	args = append(args, mediaItemID)

	rows, err := s.reader.QueryContext(ctx, `
		SELECT c.id, c.name, c.sort_name, c.overview, c.poster_path, c.backdrop_path,
		       c.tmdb_collection_id, c.source, c.created_by, c.created_at, c.updated_at,
		       COUNT(m.id) AS item_count
		FROM collections c
		INNER JOIN collection_items ci_target ON ci_target.collection_id = c.id
		LEFT JOIN collection_items ci ON ci.collection_id = c.id
		LEFT JOIN media_items m ON m.id = ci.media_item_id`+joinFilter+`
		WHERE ci_target.media_item_id = ?
		GROUP BY c.id
		HAVING `+visibleCollectionHaving+`
		ORDER BY c.sort_name COLLATE NOCASE ASC, c.name COLLATE NOCASE ASC`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list collections for item: %w", err)
	}
	defer rows.Close()

	out := make([]Collection, 0)
	for rows.Next() {
		c, err := scanCollectionWithCountRow(rows)
		if err != nil {
			return nil, err
		}
		if (restrictLibraries || maxRating != "") && c.ItemCount == 0 {
			continue
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s.populateCollectionFallbackPosters(ctx, out, allowedLibraryIDs, restrictLibraries, maxRating)
	return out, nil
}

// CollectionHasAccessibleItems reports whether a collection contains at least one item
// in the caller's allowed libraries and permitted content-rating tier.
func (s *Store) CollectionHasAccessibleItems(ctx context.Context, collectionID string, allowedLibraryIDs []string, restrictLibraries bool, maxContentRating ...string) (bool, error) {
	maxRating := ""
	if len(maxContentRating) > 0 {
		maxRating = maxContentRating[0]
	}
	if !restrictLibraries && maxRating == "" {
		return true, nil
	}
	if restrictLibraries && len(allowedLibraryIDs) == 0 {
		return false, nil
	}
	where := []string{"ci.collection_id = ?"}
	args := []any{collectionID}
	if restrictLibraries {
		placeholders := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			placeholders[i] = "?"
			args = append(args, id)
		}
		where = append(where, "m.library_id IN ("+strings.Join(placeholders, ",")+")")
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
			where = append(where, clause)
			args = append(args, rArgs...)
		}
	}
	var one int
	err := s.reader.QueryRowContext(ctx, `
		SELECT 1
		FROM collection_items ci
		INNER JOIN media_items m ON m.id = ci.media_item_id
		WHERE `+strings.Join(where, " AND ")+`
		LIMIT 1`, args...,
	).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return err == nil, err
}

func (s *Store) populateCollectionFallbackPosters(ctx context.Context, collections []Collection, allowedLibraryIDs []string, restrictLibraries bool, maxRating string) {
	if len(collections) == 0 {
		return
	}
	needIDs := make([]string, 0)
	idxByID := make(map[string]int)
	for i, c := range collections {
		if c.PosterPath == "" && c.ItemCount > 0 {
			needIDs = append(needIDs, c.ID)
			idxByID[c.ID] = i
		}
	}
	if len(needIDs) == 0 {
		return
	}

	colPH := make([]string, len(needIDs))
	args := make([]any, 0, len(needIDs)+len(allowedLibraryIDs))
	for i, id := range needIDs {
		colPH[i] = "?"
		args = append(args, id)
	}
	libFilter := ""
	if restrictLibraries {
		if len(allowedLibraryIDs) == 0 {
			return
		}
		libPH := make([]string, len(allowedLibraryIDs))
		for i, id := range allowedLibraryIDs {
			libPH[i] = "?"
			args = append(args, id)
		}
		libFilter = " AND m.library_id IN (" + strings.Join(libPH, ",") + ")"
	}
	if maxRating != "" {
		if clause, rArgs := contentRatingSQLClause(effectiveContentRatingExpr("m"), maxRating); clause != "" {
			libFilter += " AND " + clause
			args = append(args, rArgs...)
		}
	}

	rows, err := s.reader.QueryContext(ctx, `
		SELECT ci.collection_id, m.id, m.poster_path
		FROM collection_items ci
		INNER JOIN collections c ON c.id = ci.collection_id
		INNER JOIN media_items m ON m.id = ci.media_item_id
		WHERE ci.collection_id IN (`+strings.Join(colPH, ",")+`)
		  AND m.poster_path != ''`+libFilter+`
		ORDER BY ci.collection_id, `+collectionItemOrder,
		args...,
	)
	if err != nil {
		return
	}
	defer rows.Close()

	for rows.Next() {
		var cid, itemID, posterPath string
		if err := rows.Scan(&cid, &itemID, &posterPath); err != nil {
			return
		}
		if idx, ok := idxByID[cid]; ok && collections[idx].FallbackPosterItemID == "" {
			collections[idx].FallbackPosterItemID = itemID
			collections[idx].FallbackPosterPath = posterPath
		}
	}
}

func scanCollectionRow(row rowScanner) (Collection, error) {
	var (
		c          Collection
		tmdbID     sql.NullInt64
		createdStr string
		updatedStr string
	)
	err := row.Scan(
		&c.ID, &c.Name, &c.SortName, &c.Overview, &c.PosterPath, &c.BackdropPath,
		&tmdbID, &c.Source, &c.CreatedBy, &createdStr, &updatedStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Collection{}, ErrNotFound
	}
	if err != nil {
		return Collection{}, err
	}
	if tmdbID.Valid && tmdbID.Int64 > 0 {
		v := int(tmdbID.Int64)
		c.TMDBCollectionID = &v
	}
	c.CreatedAt = parseTime(createdStr)
	c.UpdatedAt = parseTime(updatedStr)
	return c, nil
}

func scanCollectionWithCountRow(row rowScanner) (Collection, error) {
	var (
		c          Collection
		tmdbID     sql.NullInt64
		createdStr string
		updatedStr string
	)
	err := row.Scan(
		&c.ID, &c.Name, &c.SortName, &c.Overview, &c.PosterPath, &c.BackdropPath,
		&tmdbID, &c.Source, &c.CreatedBy, &createdStr, &updatedStr,
		&c.ItemCount,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return Collection{}, ErrNotFound
	}
	if err != nil {
		return Collection{}, err
	}
	if tmdbID.Valid && tmdbID.Int64 > 0 {
		v := int(tmdbID.Int64)
		c.TMDBCollectionID = &v
	}
	c.CreatedAt = parseTime(createdStr)
	c.UpdatedAt = parseTime(updatedStr)
	return c, nil
}

// CollectionBackfillMovie is a TMDB-identified movie not yet in any TMDB collection.
type CollectionBackfillMovie struct {
	ItemID string
	TMDBID string
}

// ListMoviesForCollectionBackfill returns movies with a TMDB ID that belong to no TMDB-sourced
// collection, so enabling Collections can sort already-indexed movies into theirs.
func (s *Store) ListMoviesForCollectionBackfill(ctx context.Context) ([]CollectionBackfillMovie, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT m.id, m.tmdb_id
		FROM media_items m
		WHERE m.kind = 'movie' AND m.tmdb_id != ''
		  AND NOT EXISTS (
			SELECT 1 FROM collection_items ci
			JOIN collections c ON c.id = ci.collection_id
			WHERE ci.media_item_id = m.id AND c.source = 'tmdb'
		  )
		ORDER BY m.tmdb_id
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CollectionBackfillMovie
	for rows.Next() {
		var m CollectionBackfillMovie
		if err := rows.Scan(&m.ItemID, &m.TMDBID); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}
