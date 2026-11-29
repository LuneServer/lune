package library

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
)

// MaxImageUploadBytes caps an uploaded poster or backdrop.
const MaxImageUploadBytes = 10 << 20

// ErrInvalidImage reports an unusable image choice or upload.
var ErrInvalidImage = errors.New("invalid image")

// ErrImagesUnavailable reports that no image provider (TMDB) is configured.
var ErrImagesUnavailable = errors.New("image search needs TMDB to be configured")

// ImageOptions lists the artwork TMDB offers for a title.
type ImageOptions struct {
	Configured bool
	MediaType  string // "movie" | "tv"
	TMDBID     string
	Candidates []metadata.ImageCandidate
}

// SetArtworkDir sets <DataDir>/artwork, where uploaded images are stored (under custom/).
func (s *Service) SetArtworkDir(dir string) {
	s.mu.Lock()
	s.artworkDir = dir
	s.mu.Unlock()
}

func validImageKind(kind string) error {
	if kind != FieldPoster && kind != FieldBackdrop {
		return fmt.Errorf("%w: kind must be poster or backdrop", ErrInvalidImage)
	}
	return nil
}

func (s *Service) imageProvider() (metadata.ImageProvider, bool) {
	p, ok := s.enricher.(metadata.ImageProvider)
	return p, ok && p != nil
}

func (s *Service) listImages(ctx context.Context, mediaType, tmdbID string) (ImageOptions, error) {
	opts := ImageOptions{MediaType: mediaType, TMDBID: tmdbID, Candidates: []metadata.ImageCandidate{}}
	p, ok := s.imageProvider()
	if !ok {
		return opts, nil
	}
	opts.Configured = true
	if strings.TrimSpace(tmdbID) == "" {
		return opts, nil
	}
	list, err := p.ListImages(ctx, mediaType, tmdbID)
	if err != nil {
		return opts, err
	}
	opts.Candidates = list
	return opts, nil
}

// ListItemImages returns TMDB's posters and backdrops for an item (an episode's are its show's).
func (s *Service) ListItemImages(ctx context.Context, itemID string) (ImageOptions, error) {
	item, err := s.GetItem(ctx, itemID)
	if err != nil {
		return ImageOptions{}, err
	}
	mediaType := "movie"
	if item.Kind == "episode" {
		mediaType = "tv"
	}
	return s.listImages(ctx, mediaType, item.TMDBID)
}

func (s *Service) downloadTMDBImage(ctx context.Context, kind, tmdbPath string) (string, error) {
	p, ok := s.imageProvider()
	if !ok {
		return "", ErrImagesUnavailable
	}
	path, err := p.DownloadImage(ctx, kind, tmdbPath)
	if errors.Is(err, metadata.ErrInvalidImage) || errors.Is(err, metadata.ErrArtworkNotFound) {
		return "", fmt.Errorf("%w: %v", ErrInvalidImage, err)
	}
	return path, err
}

// saveUploadedImage validates a JPEG/PNG/WebP upload and stores it under artwork/custom.
func (s *Service) saveUploadedImage(data []byte) (string, error) {
	if len(data) == 0 {
		return "", fmt.Errorf("%w: empty upload", ErrInvalidImage)
	}
	if len(data) > MaxImageUploadBytes {
		return "", fmt.Errorf("%w: images are limited to %d MiB", ErrInvalidImage, MaxImageUploadBytes>>20)
	}
	ext := ""
	switch http.DetectContentType(data) {
	case "image/jpeg":
		ext = ".jpg"
	case "image/png":
		ext = ".png"
	case "image/webp":
		ext = ".webp"
	default:
		return "", fmt.Errorf("%w: upload a JPEG, PNG or WebP image", ErrInvalidImage)
	}
	s.mu.Lock()
	root := s.artworkDir
	s.mu.Unlock()
	if root == "" {
		return "", errors.New("artwork directory not configured")
	}
	dir := filepath.Join(root, "custom")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, uuid.NewString()+ext)
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return dst, nil
}

func withLock(locks []string, field string, on bool) []string {
	out := make([]string, 0, len(locks)+1)
	for _, f := range locks {
		if f != field {
			out = append(out, f)
		}
	}
	if on {
		out = append(out, field)
	}
	return out
}

func (s *Service) setItemImage(ctx context.Context, itemID, kind, path string) (store.MediaItem, error) {
	item, err := s.GetItem(ctx, itemID)
	if err != nil {
		return store.MediaItem{}, err
	}
	locks, err := NormalizeLockedFields(withLock(item.LockedFields, kind, true))
	if err != nil {
		return store.MediaItem{}, err
	}
	if err := s.store.SetMediaItemArtwork(ctx, itemID, kind, path, locks); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.MediaItem{}, ErrNotFound
		}
		return store.MediaItem{}, err
	}
	return s.GetItem(ctx, itemID)
}

// ChooseItemImage sets an item's poster or backdrop to a TMDB image and locks it.
func (s *Service) ChooseItemImage(ctx context.Context, itemID, kind, tmdbPath string) (store.MediaItem, error) {
	if err := validImageKind(kind); err != nil {
		return store.MediaItem{}, err
	}
	if _, err := s.GetItem(ctx, itemID); err != nil {
		return store.MediaItem{}, err
	}
	path, err := s.downloadTMDBImage(ctx, kind, tmdbPath)
	if err != nil {
		return store.MediaItem{}, err
	}
	return s.setItemImage(ctx, itemID, kind, path)
}

// UploadItemImage sets an item's poster or backdrop to an uploaded image and locks it.
func (s *Service) UploadItemImage(ctx context.Context, itemID, kind string, data []byte) (store.MediaItem, error) {
	if err := validImageKind(kind); err != nil {
		return store.MediaItem{}, err
	}
	if _, err := s.GetItem(ctx, itemID); err != nil {
		return store.MediaItem{}, err
	}
	path, err := s.saveUploadedImage(data)
	if err != nil {
		return store.MediaItem{}, err
	}
	return s.setItemImage(ctx, itemID, kind, path)
}

// ResetItemImage unlocks an item's poster or backdrop and refreshes the item so local or TMDB
// artwork takes its place again.
func (s *Service) ResetItemImage(ctx context.Context, itemID, kind string) (store.MediaItem, error) {
	if err := validImageKind(kind); err != nil {
		return store.MediaItem{}, err
	}
	item, err := s.GetItem(ctx, itemID)
	if err != nil {
		return store.MediaItem{}, err
	}
	locks, err := NormalizeLockedFields(withLock(item.LockedFields, kind, false))
	if err != nil {
		return store.MediaItem{}, err
	}
	if err := s.store.SetMediaItemArtwork(ctx, itemID, kind, "", locks); err != nil {
		return store.MediaItem{}, err
	}
	// Movies re-fetch from their bound TMDB ID; an episode refreshes like "Refresh Metadata"
	// (passing its series ID would also rewrite its series title).
	tmdbID := item.TMDBID
	if item.Kind == "episode" {
		tmdbID = ""
	}
	if refreshed, err := s.RefreshItem(ctx, itemID, "", nil, tmdbID); err == nil {
		return refreshed, nil
	} else {
		s.logger.Warn("refresh after image reset failed", "item_id", itemID, "error", err)
	}
	return s.GetItem(ctx, itemID)
}

// loadSeriesOverride returns a series' override, or a new unsaved one, plus its episodes.
func (s *Service) loadSeriesOverride(ctx context.Context, libraryID, seriesTitle string) (store.SeriesOverride, []store.EpisodeWithProgress, bool, error) {
	eps, err := s.store.ListSeriesEpisodes(ctx, libraryID, seriesTitle, "", nil, false)
	if err != nil {
		return store.SeriesOverride{}, nil, false, err
	}
	if len(eps) == 0 {
		return store.SeriesOverride{}, nil, false, ErrNotFound
	}
	current := eps[0].Item.SeriesTitle
	o, exists, err := s.GetSeriesOverride(ctx, libraryID, current)
	if err != nil {
		return store.SeriesOverride{}, nil, false, err
	}
	if !exists {
		o = store.SeriesOverride{LibraryID: libraryID, SeriesTitle: current, TMDBID: majorityTMDBID(eps),
			Aliases: []string{store.NormalizeSeriesKey(current)}}
	}
	return o, eps, exists, nil
}

// ListSeriesImages returns TMDB's posters and backdrops for a series.
func (s *Service) ListSeriesImages(ctx context.Context, libraryID, seriesTitle string) (ImageOptions, error) {
	o, eps, _, err := s.loadSeriesOverride(ctx, libraryID, seriesTitle)
	if err != nil {
		return ImageOptions{}, err
	}
	tmdbID := majorityTMDBID(eps)
	if tmdbID == "" {
		tmdbID = o.TMDBID
	}
	return s.listImages(ctx, "tv", tmdbID)
}

func (s *Service) setSeriesImage(ctx context.Context, libraryID, seriesTitle, kind, path string) (store.SeriesOverride, error) {
	o, _, _, err := s.loadSeriesOverride(ctx, libraryID, seriesTitle)
	if err != nil {
		return store.SeriesOverride{}, err
	}
	if kind == FieldPoster {
		o.PosterPath = path
	} else {
		o.BackdropPath = path
	}
	if o.LockedFields, err = normalizeFieldList(withLock(o.LockedFields, kind, true), SeriesLockableFields); err != nil {
		return store.SeriesOverride{}, err
	}
	return s.store.SaveSeriesOverride(ctx, o)
}

// ChooseSeriesImage sets a series' poster or backdrop to a TMDB image and locks it.
func (s *Service) ChooseSeriesImage(ctx context.Context, libraryID, seriesTitle, kind, tmdbPath string) (store.SeriesOverride, error) {
	if err := validImageKind(kind); err != nil {
		return store.SeriesOverride{}, err
	}
	if _, _, _, err := s.loadSeriesOverride(ctx, libraryID, seriesTitle); err != nil {
		return store.SeriesOverride{}, err
	}
	path, err := s.downloadTMDBImage(ctx, kind, tmdbPath)
	if err != nil {
		return store.SeriesOverride{}, err
	}
	return s.setSeriesImage(ctx, libraryID, seriesTitle, kind, path)
}

// UploadSeriesImage sets a series' poster or backdrop to an uploaded image and locks it.
func (s *Service) UploadSeriesImage(ctx context.Context, libraryID, seriesTitle, kind string, data []byte) (store.SeriesOverride, error) {
	if err := validImageKind(kind); err != nil {
		return store.SeriesOverride{}, err
	}
	if _, _, _, err := s.loadSeriesOverride(ctx, libraryID, seriesTitle); err != nil {
		return store.SeriesOverride{}, err
	}
	path, err := s.saveUploadedImage(data)
	if err != nil {
		return store.SeriesOverride{}, err
	}
	return s.setSeriesImage(ctx, libraryID, seriesTitle, kind, path)
}

// ResetSeriesImage unlocks a series' poster or backdrop so the episodes' artwork shows again.
func (s *Service) ResetSeriesImage(ctx context.Context, libraryID, seriesTitle, kind string) (store.SeriesOverride, error) {
	if err := validImageKind(kind); err != nil {
		return store.SeriesOverride{}, err
	}
	o, _, exists, err := s.loadSeriesOverride(ctx, libraryID, seriesTitle)
	if err != nil || !exists {
		return store.SeriesOverride{}, err
	}
	if kind == FieldPoster {
		o.PosterPath = ""
	} else {
		o.BackdropPath = ""
	}
	o.LockedFields = withLock(o.LockedFields, kind, false)
	if len(o.LockedFields) == 0 {
		return store.SeriesOverride{}, s.store.DeleteSeriesOverride(ctx, o.ID)
	}
	return s.store.SaveSeriesOverride(ctx, o)
}

// GetSeriesOverrideByID returns an override by ID (for serving its artwork).
func (s *Service) GetSeriesOverrideByID(ctx context.Context, id string) (store.SeriesOverride, error) {
	o, err := s.store.GetSeriesOverrideByID(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		return store.SeriesOverride{}, ErrNotFound
	}
	return o, err
}
