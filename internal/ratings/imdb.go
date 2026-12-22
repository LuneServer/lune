package ratings

import (
	"bufio"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/urlredact"
)

// DefaultIMDbDatasetURL is IMDb's official non-commercial daily ratings dataset.
const DefaultIMDbDatasetURL = "https://datasets.imdbws.com/title.ratings.tsv.gz"

const imdbCacheFilename = "imdb_title.ratings.tsv.gz"

// imdbSyncResult captures the outcome of an IMDb dataset sync pass.
type imdbSyncResult struct {
	Downloaded bool
	Matched    int
	NotMod     bool
}

func (s *Service) imdbCachePath() string {
	if strings.TrimSpace(s.dataDir) == "" {
		return ""
	}
	return filepath.Join(s.dataDir, "cache", imdbCacheFilename)
}

// syncIMDb downloads IMDb's title.ratings.tsv.gz (respecting conditional GET headers) and
// updates cached IMDb ratings for all catalog items that have an IMDb ID.
func (s *Service) syncIMDb(ctx context.Context, targets []store.RatingTarget, force bool) (imdbSyncResult, error) {
	needed := make(map[string]struct{}, len(targets))
	for _, t := range targets {
		if t.IMDBID != "" {
			needed[t.IMDBID] = struct{}{}
		}
	}
	if len(needed) == 0 {
		return imdbSyncResult{}, nil
	}

	cachePath := s.imdbCachePath()
	hasCache := false
	if cachePath != "" {
		if st, err := os.Stat(cachePath); err == nil && st.Size() > 0 {
			hasCache = true
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.imdbURL, nil)
	if err != nil {
		return imdbSyncResult{}, urlredact.Query(err)
	}
	req.Header.Set("User-Agent", "LuneMediaServer/1.0 (+https://github.com/LuneServer/lune)")

	if !force && hasCache && s.store != nil {
		if etag, err := s.store.GetSetting(ctx, imdbETagKey); err == nil && etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		if lastMod, err := s.store.GetSetting(ctx, imdbLastModKey); err == nil && lastMod != "" {
			req.Header.Set("If-Modified-Since", lastMod)
		}
	}

	resp, err := s.httpClient.Do(req)
	if err != nil {
		err = urlredact.Query(err)
		// If offline or transient error, still try applying any cached file for newly added items.
		if hasCache {
			matched, parseErr := s.applyIMDbFile(ctx, cachePath, needed)
			if parseErr == nil {
				return imdbSyncResult{Matched: matched}, err
			}
		}
		return imdbSyncResult{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotModified && hasCache {
		matched, parseErr := s.applyIMDbFile(ctx, cachePath, needed)
		if parseErr != nil {
			return imdbSyncResult{}, parseErr
		}
		return imdbSyncResult{NotMod: true, Matched: matched}, nil
	}
	if resp.StatusCode != http.StatusOK {
		return imdbSyncResult{}, fmt.Errorf("imdb dataset returned HTTP %d", resp.StatusCode)
	}

	var entries []store.ExternalRating
	if cachePath != "" {
		if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
			return imdbSyncResult{}, err
		}
		tmpPath := cachePath + ".tmp"
		f, err := os.Create(tmpPath)
		if err != nil {
			return imdbSyncResult{}, err
		}
		_, copyErr := io.Copy(f, resp.Body)
		closeErr := f.Close()
		if copyErr != nil {
			_ = os.Remove(tmpPath)
			return imdbSyncResult{}, copyErr
		}
		if closeErr != nil {
			_ = os.Remove(tmpPath)
			return imdbSyncResult{}, closeErr
		}
		if err := os.Rename(tmpPath, cachePath); err != nil {
			_ = os.Remove(tmpPath)
			return imdbSyncResult{}, err
		}
		entries, err = parseIMDbGzipFile(cachePath, needed)
		if err != nil {
			return imdbSyncResult{}, err
		}
	} else {
		entries, err = parseIMDbGzipReader(resp.Body, needed)
		if err != nil {
			return imdbSyncResult{}, err
		}
	}

	if s.store != nil {
		if etag := strings.TrimSpace(resp.Header.Get("ETag")); etag != "" {
			_ = s.store.SetSetting(ctx, imdbETagKey, etag)
		}
		if lastMod := strings.TrimSpace(resp.Header.Get("Last-Modified")); lastMod != "" {
			_ = s.store.SetSetting(ctx, imdbLastModKey, lastMod)
		}
		if err := s.store.UpsertIMDbRatings(ctx, entries); err != nil {
			return imdbSyncResult{}, err
		}
	}

	return imdbSyncResult{Downloaded: true, Matched: len(entries)}, nil
}

func (s *Service) applyIMDbFile(ctx context.Context, path string, needed map[string]struct{}) (int, error) {
	entries, err := parseIMDbGzipFile(path, needed)
	if err != nil {
		return 0, err
	}
	if len(entries) > 0 && s.store != nil {
		if err := s.store.UpsertIMDbRatings(ctx, entries); err != nil {
			return 0, err
		}
	}
	return len(entries), nil
}

func parseIMDbGzipFile(path string, needed map[string]struct{}) ([]store.ExternalRating, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return parseIMDbGzipReader(f, needed)
}

func parseIMDbGzipReader(r io.Reader, needed map[string]struct{}) ([]store.ExternalRating, error) {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return nil, fmt.Errorf("decompress imdb ratings: %w", err)
	}
	defer gz.Close()

	now := time.Now().UTC()
	out := make([]store.ExternalRating, 0, min(len(needed), 256))
	scanner := bufio.NewScanner(gz)
	scanner.Buffer(make([]byte, 0, 64*1024), 512*1024)

	first := true
	for scanner.Scan() {
		line := scanner.Text()
		if first {
			first = false
			if strings.HasPrefix(line, "tconst\t") {
				continue
			}
		}
		tab1 := strings.IndexByte(line, '\t')
		if tab1 <= 0 {
			continue
		}
		tconst := strings.ToLower(line[:tab1])
		if _, ok := needed[tconst]; !ok {
			continue
		}
		rest := line[tab1+1:]
		tab2 := strings.IndexByte(rest, '\t')
		if tab2 <= 0 {
			continue
		}
		rating, err := strconv.ParseFloat(rest[:tab2], 64)
		if err != nil || rating <= 0 || rating > 10 {
			continue
		}
		votes, err := strconv.Atoi(strings.TrimSpace(rest[tab2+1:]))
		if err != nil || votes < 0 {
			votes = 0
		}
		rv := rating
		vv := votes
		out = append(out, store.ExternalRating{
			LookupKey:     "imdb:" + tconst,
			IMDbRating:    &rv,
			IMDbVotes:     &vv,
			IMDbUpdatedAt: &now,
		})
	}
	if err := scanner.Err(); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("read imdb ratings: %w", err)
	}
	return out, nil
}
