package library

import (
	"slices"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// TMDB lists a new episode as "TBA" (or with no name) until its name is announced, often only
// days before or after it airs. An episode matched while it had no name is marked pending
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

// markTitlePending sets item.TitlePendingSince after an enrichment attempt. A matched episode
// whose TMDB name is missing or a placeholder ("TBA", "Episode 5") is pending, unless an admin
// locked its title; a match with a name clears it. A failed lookup keeps the previous state,
// so a TMDB outage does not end the re-checks. The store keeps the first pending time.
func markTitlePending(item *store.MediaItem, lockedFields []string, remote metadata.EnrichedInfo, enrichErr error, previous *time.Time, now time.Time) {
	if item.Kind != "episode" || slices.Contains(lockedFields, FieldTitle) {
		item.TitlePendingSince = nil
		return
	}
	if enrichErr != nil {
		item.TitlePendingSince = previous
		return
	}
	if isGenericEpisodeTitle(remote.Title) {
		t := now
		item.TitlePendingSince = &t
		return
	}
	item.TitlePendingSince = nil
}

func (s *Service) clock() time.Time {
	if s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}
