package library

import (
	"slices"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// TMDB lists a new episode as "TBA" (or with no name) until its name is announced, often only
// days before or after it airs. An episode left with a placeholder title is marked pending
// (title_pending_since), and incremental scans re-enrich it while its file is unchanged: at most
// once per titleRecheckInterval, for titleRecheckWindow after it was first marked. An episode
// that aired more than titleRecheckWindow ago is never marked: TMDB names episodes around when
// they air, so an old "Episode 5" stays that way and re-checking it only costs probes and
// TMDB requests (a back-catalogue import of a show TMDB never names would otherwise re-check
// every episode twice a day for a month).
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
// "S01E05", "Episode 5", or its own number; a numeric name like "222" is a title), so one named by its .nfo or filename is never re-checked even when
// TMDB has no name for it. It becomes pending only after a successful TMDB match; a failed
// lookup keeps the previous state, so a TMDB outage does not end the re-checks and an
// unmatched show never starts them. An admin-locked title is never pending, and nor is one
// that aired over titleRecheckWindow ago (airedLongAgo). The store keeps the first pending time.
func markTitlePending(item *store.MediaItem, lockedFields []string, enrichErr error, previous *time.Time, now time.Time) {
	if item.Kind != "episode" || slices.Contains(lockedFields, FieldTitle) || !isPlaceholderTitle(item.Title, item.EpisodeNumber, item.AbsoluteEpisodeNumber) || airedLongAgo(item.ReleaseDate, now) {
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

// airedLongAgo reports whether releaseDate (TMDB's air_date, "2006-01-02", or the show's first
// air date when the episode lookup failed) is more than titleRecheckWindow before now. A
// missing or unreadable date is not long ago, so such episodes are still re-checked.
func airedLongAgo(releaseDate string, now time.Time) bool {
	if len(releaseDate) < 10 {
		return false
	}
	aired, err := time.Parse("2006-01-02", releaseDate[:10])
	if err != nil {
		return false
	}
	return now.Sub(aired) > titleRecheckWindow
}

func (s *Service) clock() time.Time {
	if s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}
