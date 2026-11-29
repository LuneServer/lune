package library

import (
	"slices"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// TMDB lists a new episode as "TBA" (or with no name) until its name is announced, often only
// days before or after it airs. An episode left with a placeholder title is marked pending
// (title_pending_since), and incremental scans re-enrich it while its file is unchanged: at most
// once per titleRecheckInterval, for titleRecheckWindow after it was first marked.
const (
	titleRecheckInterval = 12 * time.Hour
	titleRecheckWindow   = 30 * 24 * time.Hour
)

// titleRecheckDue reports whether an unchanged, indexed episode waiting for its TMDB name
// should be re-enriched by the scan running at now. UpdatedAt is when the item was last
// written, which a re-check does too.
func titleRecheckDue(fp store.MediaFileFingerprint, now time.Time) bool {
	if fp.TitlePendingSince.IsZero() {
		return false
	}
	return now.Sub(fp.TitlePendingSince) <= titleRecheckWindow && now.Sub(fp.UpdatedAt) >= titleRecheckInterval
}

// markTitlePending sets item.TitlePendingSince once an enrichment attempt has settled the
// item's title. An episode is pending while that title is still a placeholder ("TBA",
// "S01E05", "Episode 5"), so one named by its .nfo or filename is never re-checked even when
// TMDB has no name for it. It becomes pending only after a successful TMDB match; a failed
// lookup keeps the previous state, so a TMDB outage does not end the re-checks and an
// unmatched show never starts them. An admin-locked title is never pending. The store keeps
// the first pending time.
func markTitlePending(item *store.MediaItem, lockedFields []string, enrichErr error, previous *time.Time, now time.Time) {
	if item.Kind != "episode" || slices.Contains(lockedFields, FieldTitle) || !isGenericEpisodeTitle(item.Title) {
		item.TitlePendingSince = nil
		return
	}
	if enrichErr != nil {
		item.TitlePendingSince = previous
		return
	}
	t := now
	item.TitlePendingSince = &t
}

func (s *Service) clock() time.Time {
	if s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}
