package metadata

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

// ImageCandidate is one poster or backdrop TMDB offers for a title.
type ImageCandidate struct {
	Kind        string  `json:"kind" enum:"poster,backdrop"`
	FilePath    string  `json:"file_path" doc:"TMDB image path, sent back to choose this image"`
	Width       int     `json:"width"`
	Height      int     `json:"height"`
	Language    string  `json:"language,omitempty" doc:"ISO 639-1 language of any text in the image; empty for textless art"`
	VoteAverage float64 `json:"vote_average"`
	VoteCount   int     `json:"vote_count"`
	PreviewURL  string  `json:"preview_url" doc:"Small TMDB-hosted preview"`
}

// ImageProvider lists and downloads alternative artwork for a TMDB title.
type ImageProvider interface {
	// ListImages returns the posters and backdrops of a TMDB movie or TV show (mediaType
	// "movie" or "tv"), best voted first.
	ListImages(ctx context.Context, mediaType, tmdbID string) ([]ImageCandidate, error)
	// DownloadImage caches a TMDB image (kind "poster" or "backdrop") at the size Lune uses for
	// that kind and returns its local path.
	DownloadImage(ctx context.Context, kind, filePath string) (string, error)
}

// ErrInvalidImage reports an unusable image path or kind.
var ErrInvalidImage = errors.New("invalid image")

const maxImageCandidates = 60

// ListImages implements ImageProvider.
func (c *TMDBClient) ListImages(ctx context.Context, mediaType, tmdbID string) ([]ImageCandidate, error) {
	if mediaType != "movie" && mediaType != "tv" {
		return nil, fmt.Errorf("%w: unknown media type %q", ErrInvalidImage, mediaType)
	}
	id, err := strconv.Atoi(strings.TrimSpace(tmdbID))
	if err != nil || id <= 0 {
		return nil, fmt.Errorf("%w: invalid tmdb id %q", ErrInvalidImage, tmdbID)
	}
	type tmdbImage struct {
		FilePath    string  `json:"file_path"`
		Width       int     `json:"width"`
		Height      int     `json:"height"`
		Language    *string `json:"iso_639_1"`
		VoteAverage float64 `json:"vote_average"`
		VoteCount   int     `json:"vote_count"`
	}
	var resp struct {
		Posters   []tmdbImage `json:"posters"`
		Backdrops []tmdbImage `json:"backdrops"`
	}
	// No language filter: TMDB then returns art in every language plus textless art.
	if err := c.getJSON(ctx, fmt.Sprintf("/%s/%d/images", mediaType, id), url.Values{}, &resp); err != nil {
		if errors.Is(err, errTMDBNotFound) {
			return []ImageCandidate{}, nil
		}
		return nil, err
	}
	convert := func(kind, previewSize string, list []tmdbImage) []ImageCandidate {
		out := make([]ImageCandidate, 0, len(list))
		for _, img := range list {
			clean := strings.TrimPrefix(strings.TrimSpace(img.FilePath), "/")
			if !isSafeArtFilename(clean) {
				continue
			}
			lang := ""
			if img.Language != nil {
				lang = *img.Language
			}
			out = append(out, ImageCandidate{
				Kind: kind, FilePath: "/" + clean, Width: img.Width, Height: img.Height, Language: lang,
				VoteAverage: img.VoteAverage, VoteCount: img.VoteCount,
				PreviewURL: c.imageBase + "/" + previewSize + "/" + clean,
			})
		}
		sort.SliceStable(out, func(i, j int) bool {
			if out[i].VoteAverage != out[j].VoteAverage {
				return out[i].VoteAverage > out[j].VoteAverage
			}
			return out[i].VoteCount > out[j].VoteCount
		})
		if len(out) > maxImageCandidates {
			out = out[:maxImageCandidates]
		}
		return out
	}
	out := convert("poster", "w342", resp.Posters)
	return append(out, convert("backdrop", "w780", resp.Backdrops)...), nil
}

// DownloadImage implements ImageProvider, caching posters at w780 and backdrops at w1280 in the
// same sharded <DataDir>/artwork/tmdb cache scans use.
func (c *TMDBClient) DownloadImage(ctx context.Context, kind, filePath string) (string, error) {
	size := ""
	switch kind {
	case "poster":
		size = "w780"
	case "backdrop":
		size = "w1280"
	default:
		return "", fmt.Errorf("%w: unknown image kind %q", ErrInvalidImage, kind)
	}
	if _, _, _, ok := c.tmdbArtworkPath(size, filePath); !ok {
		return "", fmt.Errorf("%w: invalid tmdb image path", ErrInvalidImage)
	}
	p, err := c.downloadTMDBArtwork(ctx, size, filePath, false)
	if err != nil {
		return "", err
	}
	if kind == "backdrop" && c.fullResBackdrops.Load() {
		_, _ = c.downloadTMDBArtwork(ctx, "original", filePath, false)
	}
	return p, nil
}
