package api

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// AuditPersonDTO names an account that still exists.
type AuditPersonDTO struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
}

// AuditItemDTO names a library item that still exists.
type AuditItemDTO struct {
	ID                    string `json:"id"`
	Title                 string `json:"title"`
	SeriesTitle           string `json:"series_title,omitempty"`
	SeasonNumber          *int   `json:"season_number,omitempty"`
	EpisodeNumber         *int   `json:"episode_number,omitempty"`
	AbsoluteEpisodeNumber *int   `json:"absolute_episode_number,omitempty"`
}

// The log stores who acted as an ID, and everything else as text in detail. These patterns read
// back the account or item that text refers to. They are anchored, and step over quoted values
// whole, so nothing typed by a visitor can pose as a reference.
const auditQuoted = `"(?:[^"\\]|\\.)*"`

var (
	auditForUsername    = regexp.MustCompile(`^[^"]*(` + auditQuoted + `)`)
	auditSwitchedTo     = regexp.MustCompile(`^switched profile from ` + auditQuoted + ` to (` + auditQuoted + `)`)
	auditPairedAs       = regexp.MustCompile(`^signed in \S+ ` + auditQuoted + ` as @(\S+) via admin-issued`)
	auditPairingFor     = regexp.MustCompile(` code for @(\S+)$`)
	auditManagedProfile = regexp.MustCompile(`managed profile (?:` + auditQuoted + ` \()?([^\s()"]+)`)
	auditImportTarget   = regexp.MustCompile(`^target=(\S+)`)
	auditRoomItem       = regexp.MustCompile(` for item (\S+)$`)
)

type auditRef struct {
	username string
	userID   string
	itemID   string
}

// auditReference finds the account or item an event is about. Events that hold what somebody
// typed, such as a failed sign-in, are deliberately absent: that text is not an account.
func auditReference(eventType, detail string) auditRef {
	first := func(re *regexp.Regexp) string {
		m := re.FindStringSubmatch(detail)
		if m == nil {
			return ""
		}
		if strings.HasPrefix(m[1], `"`) {
			s, err := strconv.Unquote(m[1])
			if err != nil {
				return ""
			}
			return s
		}
		return m[1]
	}
	switch eventType {
	case "admin.user_created", "admin.user_enabled", "admin.user_disabled", "admin.user_updated",
		"admin.user_role_changed", "admin.user_library_access_updated", "admin.password_reset",
		"admin.totp_policy_updated", "admin.totp_reset", "admin.parental_controls_updated",
		"admin.remote_quality_updated", "admin.pin_set", "admin.pin_cleared", "admin.sessions_revoked",
		"auth.pin_set", "auth.pin_cleared", "auth.pin_failed":
		return auditRef{username: first(auditForUsername)}
	case "auth.profile_switched":
		return auditRef{username: first(auditSwitchedTo)}
	case "auth.pair_ticket_redeemed":
		return auditRef{username: first(auditPairedAs)}
	case "admin.airlock_pair_opened":
		return auditRef{username: first(auditPairingFor)}
	case "auth.pin_rate_limited":
		return auditRef{userID: first(auditForUsername)}
	case "household.profile_created", "household.profile_updated",
		"household.profile_avatar_updated", "household.profile_avatar_deleted":
		return auditRef{userID: first(auditManagedProfile)}
	case "importer.watch_state":
		return auditRef{userID: first(auditImportTarget)}
	case "together.room_created":
		return auditRef{itemID: first(auditRoomItem)}
	}
	return auditRef{}
}

type auditNameStore interface {
	AuditPeople(ctx context.Context, ids, usernames []string) ([]store.AuditPerson, error)
	AuditTitles(ctx context.Context, ids []string) ([]store.AuditTitle, error)
}

// nameAuditEvents converts events for the API and adds the names behind their IDs, with one
// query for people and one for titles however many events there are.
func nameAuditEvents(ctx context.Context, st auditNameStore, events []store.AuditEvent) ([]AuditEventDTO, error) {
	refs := make([]auditRef, len(events))
	var ids, usernames, itemIDs []string
	seen := map[string]bool{}
	collect := func(list *[]string, kind, v string) {
		if v != "" && !seen[kind+v] {
			seen[kind+v] = true
			*list = append(*list, v)
		}
	}
	for i, ev := range events {
		refs[i] = auditReference(ev.EventType, ev.Detail)
		collect(&ids, "id:", ev.ActorID)
		collect(&ids, "id:", refs[i].userID)
		collect(&usernames, "name:", strings.ToLower(refs[i].username))
		collect(&itemIDs, "item:", refs[i].itemID)
	}

	people, err := st.AuditPeople(ctx, ids, usernames)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]store.AuditPerson, len(people))
	byUsername := make(map[string]store.AuditPerson, len(people))
	for _, p := range people {
		byID[p.ID] = p
		byUsername[strings.ToLower(p.Username)] = p
	}
	titles, err := st.AuditTitles(ctx, itemIDs)
	if err != nil {
		return nil, err
	}
	items := make(map[string]store.AuditTitle, len(titles))
	for _, t := range titles {
		items[t.ID] = t
	}

	out := make([]AuditEventDTO, 0, len(events))
	for i, ev := range events {
		dto := AuditEventDTO{
			ID:        ev.ID,
			EventType: ev.EventType,
			ActorID:   ev.ActorID,
			ClientIP:  ev.ClientIP,
			Detail:    ev.Detail,
			CreatedAt: ev.CreatedAt,
		}
		if p, ok := byID[ev.ActorID]; ok {
			dto.Actor = auditPersonDTO(p)
		}
		if p, ok := byID[refs[i].userID]; ok {
			dto.Target = auditPersonDTO(p)
		} else if p, ok := byUsername[strings.ToLower(refs[i].username)]; ok && !p.CreatedAt.After(ev.CreatedAt.Add(time.Second)) {
			// A username can be taken again after its account is deleted. An account made after
			// the event is somebody else.
			dto.Target = auditPersonDTO(p)
		}
		if t, ok := items[refs[i].itemID]; ok {
			dto.Item = &AuditItemDTO{
				ID:                    t.ID,
				Title:                 t.Title,
				SeriesTitle:           t.SeriesTitle,
				SeasonNumber:          t.SeasonNumber,
				EpisodeNumber:         t.EpisodeNumber,
				AbsoluteEpisodeNumber: t.AbsoluteEpisodeNumber,
			}
		}
		out = append(out, dto)
	}
	return out, nil
}

func auditPersonDTO(p store.AuditPerson) *AuditPersonDTO {
	return &AuditPersonDTO{ID: p.ID, Username: p.Username, DisplayName: p.DisplayName}
}
