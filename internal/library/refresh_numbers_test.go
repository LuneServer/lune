package library

import (
	"context"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
)

// splitSeasonEnricher stands in for TMDB keeping a show in one 24-episode season while the
// files follow TVDB's two seasons of 12: only an absolute number finds an episode.
type splitSeasonEnricher struct {
	mu      sync.Mutex
	lastAbs int
}

func (e *splitSeasonEnricher) EnrichMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (e *splitSeasonEnricher) EnrichEpisode(context.Context, string, string, int, int, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (e *splitSeasonEnricher) EnrichAnimeMovie(context.Context, string, string, *int) (metadata.EnrichedInfo, error) {
	return metadata.EnrichedInfo{}, nil
}

func (e *splitSeasonEnricher) EnrichAnimeEpisode(_ context.Context, _, seriesTitle string, season, episode, abs int, _ *int) (metadata.EnrichedInfo, error) {
	e.mu.Lock()
	e.lastAbs = abs
	e.mu.Unlock()
	info := metadata.EnrichedInfo{SeriesTitle: seriesTitle, Overview: "series overview", ReleaseDate: "2025-01-01"}
	if season == 1 {
		info.Title = "TMDB S01E" + string(rune('0'+episode))
		return info, nil
	}
	if abs > 0 {
		ms, me := 1, abs
		info.MappedSeason, info.MappedEpisode = &ms, &me
		info.Title = "Mobile Capital Blutgang Has Appeared!"
		info.Overview = "episode overview"
	}
	return info, nil
}

func TestRefreshItemReparsesEpisodeNumbers(t *testing.T) {
	root := t.TempDir()
	name := "A Wild Last Boss Appeared! (2025) - S02E01 - 013 - Mobile Capital Blutgang Has Appeared! [CR WEBDL-1080p][8bit][x264][EAC3 2.0][JA]-Kitsune.mkv"
	writeFileAt(t, filepath.Join(root, "A Wild Last Boss Appeared! (2025)", "Season 02", name), "video", time.Now().Add(-time.Hour))

	h := newSidecarScanHarness(t, "anime", root)
	enricher := &splitSeasonEnricher{}
	h.svc.SetEnricher(enricher)
	h.scan()
	item := h.items()[0]

	// Indexed by a parser that missed the absolute number, and so never matched on TMDB.
	two, one := 2, 1
	item.SeasonNumber, item.EpisodeNumber, item.AbsoluteEpisodeNumber = &two, &one, nil
	item.Overview = "series overview"
	if err := h.db.UpsertMediaItem(h.ctx, item); err != nil {
		t.Fatal(err)
	}

	refreshed, err := h.svc.RefreshItem(h.ctx, item.ID, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if enricher.lastAbs != 13 {
		t.Fatalf("TMDB lookup got absolute %d, want 13 from the filename", enricher.lastAbs)
	}
	if refreshed.AbsoluteEpisodeNumber == nil || *refreshed.AbsoluteEpisodeNumber != 13 {
		t.Fatalf("absolute = %v, want 13", refreshed.AbsoluteEpisodeNumber)
	}
	if *refreshed.SeasonNumber != 1 || *refreshed.EpisodeNumber != 13 || refreshed.Overview != "episode overview" {
		t.Fatalf("got S%02dE%02d overview %q, want TMDB's S01E13 details", *refreshed.SeasonNumber, *refreshed.EpisodeNumber, refreshed.Overview)
	}

	// A second refresh starts from the filename again and lands on the same episode.
	refreshed, err = h.svc.RefreshItem(h.ctx, item.ID, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if *refreshed.SeasonNumber != 1 || *refreshed.EpisodeNumber != 13 {
		t.Fatalf("second refresh: S%02dE%02d, want S01E13", *refreshed.SeasonNumber, *refreshed.EpisodeNumber)
	}
}
