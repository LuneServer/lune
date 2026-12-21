package library

import (
	"context"
	"os"
	"time"

	"github.com/LuneServer/lune/internal/metadata"
)

func (s *Service) getArtworkDir() string {
	s.mu.Lock()
	dir := s.artworkDir
	s.mu.Unlock()
	return dir
}

func (s *Service) lazyArtFetcher() (metadata.LazyArtFetcher, bool) {
	s.mu.Lock()
	e := s.enricher
	s.mu.Unlock()
	f, ok := e.(metadata.LazyArtFetcher)
	return f, ok && f != nil
}

// ensureTMDBOriginalBackdrop best-effort downloads the original-resolution TMDB backdrop
// sibling for a sharded w1280 backdrop path. Used during scans and scoped refreshes for
// touched series hero backdrops.
func (s *Service) ensureTMDBOriginalBackdrop(ctx context.Context, backdropPath string) {
	origPath, ok := s.tmdbOriginalPathFor(backdropPath)
	if !ok {
		return
	}
	if info, err := os.Stat(origPath); err == nil && !info.IsDir() && info.Size() > 0 {
		return
	}
	fetcher, ok := s.lazyArtFetcher()
	if !ok {
		return
	}
	if _, already := origUpgradeInFlight.LoadOrStore(origPath, struct{}{}); already {
		return
	}
	defer origUpgradeInFlight.Delete(origPath)

	select {
	case origUpgradeSem <- struct{}{}:
		defer func() { <-origUpgradeSem }()
	case <-ctx.Done():
		return
	}

	fetchCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if _, err := fetcher.EnsureArtwork(fetchCtx, origPath); err == nil {
		origUpgradeFail.Delete(origPath)
	}
}

// ensureSeriesHeroBackdrop downloads the full-resolution hero backdrop for a single
// series in libraryID.
func (s *Service) ensureSeriesHeroBackdrop(ctx context.Context, libraryID, seriesTitle string) {
	if s.store == nil || libraryID == "" || seriesTitle == "" {
		return
	}
	p, err := s.store.GetSeriesHeroBackdropPath(ctx, libraryID, seriesTitle)
	if err != nil {
		s.logger.Warn("failed to load series hero backdrop", "library_id", libraryID, "series", seriesTitle, "error", err)
		return
	}
	if p != "" {
		s.ensureTMDBOriginalBackdrop(ctx, p)
	}
}

// ensureSeriesHeroBackdropsForItems downloads full-resolution hero backdrops for ONLY the
// distinct series touched by itemIDs in libraryID.
func (s *Service) ensureSeriesHeroBackdropsForItems(ctx context.Context, libraryID string, itemIDs []string) {
	if s.store == nil || len(itemIDs) == 0 {
		return
	}
	paths, err := s.store.ListSeriesHeroBackdropPathsForItems(ctx, libraryID, itemIDs)
	if err != nil {
		s.logger.Warn("failed to list touched series hero backdrops", "library_id", libraryID, "error", err)
		return
	}
	for _, p := range paths {
		if ctx.Err() != nil {
			return
		}
		s.ensureTMDBOriginalBackdrop(ctx, p)
	}
}
