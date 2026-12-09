package store

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Watch Together invite policies (together_settings.invites).
const (
	TogetherInvitesEveryone   = "everyone"
	TogetherInvitesFavourites = "favourites"
	TogetherInvitesNobody     = "nobody"
)

// MaxTogetherGroupMembers bounds a saved group (rooms hold at most 16 people).
const MaxTogetherGroupMembers = 15

// TogetherPerson is someone in a user's Watch Together people list.
type TogetherPerson struct {
	User          User
	Favourite     bool
	LastWatchedAt *time.Time
}

// TogetherGroup is a named set of a user's people.
type TogetherGroup struct {
	ID        string
	Name      string
	MemberIDs []string
	CreatedAt time.Time
}

// RecordTogetherCompanions remembers that userID watched with each of others (both ways), for
// invite suggestions.
func (s *Store) RecordTogetherCompanions(ctx context.Context, userID string, others []string, at time.Time) error {
	if userID == "" || len(others) == 0 {
		return nil
	}
	stamp := at.UTC().Format(time.RFC3339Nano)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, other := range others {
		if other == "" || other == userID {
			continue
		}
		for _, pair := range [][2]string{{userID, other}, {other, userID}} {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO together_contacts (user_id, contact_id, last_watched_at)
				VALUES (?, ?, ?)
				ON CONFLICT(user_id, contact_id) DO UPDATE SET last_watched_at = excluded.last_watched_at
			`, pair[0], pair[1], stamp); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// ListTogetherPeople returns a user's favourites and recent companions (enabled accounts only),
// favourites first, then most recently watched with.
func (s *Store) ListTogetherPeople(ctx context.Context, userID string, limit int) ([]TogetherPerson, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT contact_id, favourite, last_watched_at
		FROM together_contacts
		WHERE user_id = ?
		ORDER BY favourite DESC, last_watched_at DESC
		LIMIT ?
	`, userID, limit)
	if err != nil {
		return nil, err
	}
	type meta struct {
		favourite bool
		last      *time.Time
		order     int
	}
	metas := map[string]meta{}
	var ids []string
	for rows.Next() {
		var id string
		var fav int
		var last sql.NullString
		if err := rows.Scan(&id, &fav, &last); err != nil {
			_ = rows.Close()
			return nil, err
		}
		m := meta{favourite: fav != 0, order: len(ids)}
		if last.Valid {
			if t, err := time.Parse(time.RFC3339Nano, last.String); err == nil {
				m.last = &t
			}
		}
		metas[id] = m
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	users, err := s.usersByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	out := make([]TogetherPerson, 0, len(users))
	for _, u := range users {
		if u.Disabled {
			continue
		}
		m := metas[u.ID]
		out = append(out, TogetherPerson{User: u, Favourite: m.favourite, LastWatchedAt: m.last})
	}
	sort.SliceStable(out, func(i, j int) bool { return metas[out[i].User.ID].order < metas[out[j].User.ID].order })
	return out, nil
}

// SetTogetherFavourite marks or unmarks contactID as one of userID's favourites, adding them to
// userID's people if needed.
func (s *Store) SetTogetherFavourite(ctx context.Context, userID, contactID string, favourite bool) error {
	if userID == "" || contactID == "" || userID == contactID {
		return errors.New("invalid favourite")
	}
	fav := 0
	if favourite {
		fav = 1
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO together_contacts (user_id, contact_id, favourite)
		VALUES (?, ?, ?)
		ON CONFLICT(user_id, contact_id) DO UPDATE SET favourite = excluded.favourite
	`, userID, contactID, fav)
	return err
}

// IsTogetherFavourite reports whether userID has marked contactID as a favourite.
func (s *Store) IsTogetherFavourite(ctx context.Context, userID, contactID string) (bool, error) {
	var fav int
	err := s.reader.QueryRowContext(ctx, `
		SELECT favourite FROM together_contacts WHERE user_id = ? AND contact_id = ?
	`, userID, contactID).Scan(&fav)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return fav != 0, err
}

// TogetherContactIDs returns which of ids are in userID's people list.
func (s *Store) TogetherContactIDs(ctx context.Context, userID string, ids []string) (map[string]bool, error) {
	out := make(map[string]bool, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	args := []any{userID}
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := s.reader.QueryContext(ctx, `
		SELECT contact_id FROM together_contacts
		WHERE user_id = ? AND contact_id IN (`+sqlPlaceholders(len(ids))+`)
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// ListTogetherGroups returns a user's saved groups, by name.
func (s *Store) ListTogetherGroups(ctx context.Context, userID string) ([]TogetherGroup, error) {
	rows, err := s.reader.QueryContext(ctx, `
		SELECT g.id, g.name, g.created_at, m.member_id
		FROM together_groups g
		LEFT JOIN together_group_members m ON m.group_id = g.id
		WHERE g.user_id = ?
		ORDER BY g.name COLLATE NOCASE, g.id
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TogetherGroup
	index := map[string]int{}
	for rows.Next() {
		var id, name, created string
		var member sql.NullString
		if err := rows.Scan(&id, &name, &created, &member); err != nil {
			return nil, err
		}
		i, ok := index[id]
		if !ok {
			t, _ := time.Parse(time.RFC3339Nano, created)
			out = append(out, TogetherGroup{ID: id, Name: name, CreatedAt: t, MemberIDs: []string{}})
			i = len(out) - 1
			index[id] = i
		}
		if member.Valid {
			out[i].MemberIDs = append(out[i].MemberIDs, member.String)
		}
	}
	return out, rows.Err()
}

// GetTogetherGroup returns one of userID's groups.
func (s *Store) GetTogetherGroup(ctx context.Context, userID, groupID string) (TogetherGroup, error) {
	groups, err := s.ListTogetherGroups(ctx, userID)
	if err != nil {
		return TogetherGroup{}, err
	}
	for _, g := range groups {
		if g.ID == groupID {
			return g, nil
		}
	}
	return TogetherGroup{}, ErrNotFound
}

// SaveTogetherGroup creates (empty id) or updates one of userID's groups. A nil memberIDs keeps
// the current members on update.
func (s *Store) SaveTogetherGroup(ctx context.Context, userID, groupID, name string, memberIDs []string) (TogetherGroup, error) {
	name = strings.TrimSpace(name)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return TogetherGroup{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if groupID == "" {
		groupID = uuid.NewString()
		if _, err := tx.ExecContext(ctx, `INSERT INTO together_groups (id, user_id, name) VALUES (?, ?, ?)`, groupID, userID, name); err != nil {
			return TogetherGroup{}, err
		}
		if memberIDs == nil {
			memberIDs = []string{}
		}
	} else {
		res, err := tx.ExecContext(ctx, `UPDATE together_groups SET name = COALESCE(NULLIF(?, ''), name) WHERE id = ? AND user_id = ?`, name, groupID, userID)
		if err != nil {
			return TogetherGroup{}, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return TogetherGroup{}, ErrNotFound
		}
	}
	if memberIDs != nil {
		if _, err := tx.ExecContext(ctx, `DELETE FROM together_group_members WHERE group_id = ?`, groupID); err != nil {
			return TogetherGroup{}, err
		}
		for _, id := range memberIDs {
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO together_group_members (group_id, member_id) VALUES (?, ?)`, groupID, id); err != nil {
				return TogetherGroup{}, err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return TogetherGroup{}, err
	}
	return s.GetTogetherGroup(ctx, userID, groupID)
}

// DeleteTogetherGroup removes one of userID's groups.
func (s *Store) DeleteTogetherGroup(ctx context.Context, userID, groupID string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM together_groups WHERE id = ? AND user_id = ?`, groupID, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// TogetherInvitePolicy returns who may invite userID (default everyone).
func (s *Store) TogetherInvitePolicy(ctx context.Context, userID string) (string, error) {
	var policy string
	err := s.reader.QueryRowContext(ctx, `SELECT invites FROM together_settings WHERE user_id = ?`, userID).Scan(&policy)
	if errors.Is(err, sql.ErrNoRows) {
		return TogetherInvitesEveryone, nil
	}
	if err != nil {
		return "", err
	}
	switch policy {
	case TogetherInvitesFavourites, TogetherInvitesNobody:
		return policy, nil
	}
	return TogetherInvitesEveryone, nil
}

// SetTogetherInvitePolicy stores who may invite userID.
func (s *Store) SetTogetherInvitePolicy(ctx context.Context, userID, policy string) error {
	switch policy {
	case TogetherInvitesEveryone, TogetherInvitesFavourites, TogetherInvitesNobody:
	default:
		return errors.New("invalid invite policy")
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO together_settings (user_id, invites) VALUES (?, ?)
		ON CONFLICT(user_id) DO UPDATE SET invites = excluded.invites
	`, userID, policy)
	return err
}

func (s *Store) usersByIDs(ctx context.Context, ids []string) ([]User, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := s.reader.QueryContext(ctx, `SELECT `+userSelectColumns+` FROM users WHERE id IN (`+sqlPlaceholders(len(ids))+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []User
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func sqlPlaceholders(n int) string {
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// AddTogetherContact adds contactID to userID's people (not as a favourite) if they aren't
// there yet.
func (s *Store) AddTogetherContact(ctx context.Context, userID, contactID string) error {
	if userID == "" || contactID == "" || userID == contactID {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT OR IGNORE INTO together_contacts (user_id, contact_id) VALUES (?, ?)
	`, userID, contactID)
	return err
}
