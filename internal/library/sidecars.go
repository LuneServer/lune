package library

import (
	"fmt"
	"hash/fnv"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Sidecar files are the files next to a media file that its metadata is read from:
// .nfo files (ParseLocalNFOForKind), local artwork (findSidecarArtwork) and subtitles
// (DiscoverSubtitles). Editing, adding or removing one does not touch the media file, so
// incremental scans also compare a signature of an item's sidecars with the stored one.

type sidecarStat struct {
	size  int64
	mtime int64
}

// isSidecarName reports whether a file name can be a sidecar of some media file.
func isSidecarName(name string) bool {
	if strings.EqualFold(filepath.Ext(name), ".nfo") || isSubtitleExt(name) {
		return true
	}
	for _, n := range posterSidecarNames {
		if name == n {
			return true
		}
	}
	for _, n := range backdropSidecarNames {
		if name == n {
			return true
		}
	}
	return false
}

// sidecarSource answers the two questions sidecarSignature asks about the file system.
type sidecarSource interface {
	// stat returns the size and mtime of a regular file at path.
	stat(path string) (sidecarStat, bool)
	// subtitles lists the subtitle-extension file names in dir.
	subtitles(dir string) []string
}

// sidecarIndex is a sidecarSource filled during a library walk, so a scan needs no extra
// file system calls per item.
type sidecarIndex struct {
	files map[string]sidecarStat
	subs  map[string][]string // dir -> subtitle file names
}

func newSidecarIndex() *sidecarIndex {
	return &sidecarIndex{files: map[string]sidecarStat{}, subs: map[string][]string{}}
}

// add records a walked file if its name can be a sidecar.
func (x *sidecarIndex) add(path string, d fs.DirEntry) error {
	name := d.Name()
	if !isSidecarName(name) {
		return nil
	}
	info, err := d.Info()
	if err != nil {
		return err
	}
	x.files[path] = sidecarStat{size: info.Size(), mtime: info.ModTime().UnixNano()}
	if isSubtitleExt(name) {
		dir := filepath.Dir(path)
		x.subs[dir] = append(x.subs[dir], name)
	}
	return nil
}

func (x *sidecarIndex) stat(path string) (sidecarStat, bool) {
	st, ok := x.files[path]
	return st, ok
}

func (x *sidecarIndex) subtitles(dir string) []string { return x.subs[dir] }

// diskSidecars reads the file system directly, for single-item refreshes.
type diskSidecars struct{}

func (diskSidecars) stat(path string) (sidecarStat, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return sidecarStat{}, false
	}
	return sidecarStat{size: info.Size(), mtime: info.ModTime().UnixNano()}, true
}

func (diskSidecars) subtitles(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && isSubtitleExt(e.Name()) {
			names = append(names, e.Name())
		}
	}
	return names
}

// sidecarSignature fingerprints (path, size, mtime) of every sidecar present for the media
// file. Candidates are a superset of what the readers use (movie.nfo and tvshow.nfo are
// watched whatever the item's kind): an unrelated change costs one extra re-process, a
// missed one would leave stale metadata. The result is never empty.
func sidecarSignature(rootPath, mediaPath string, src sidecarSource) string {
	dir := filepath.Dir(mediaPath)
	dirs := []string{dir}
	if parent := filepath.Dir(dir); parent != dir && rootPath != "" && isSubpath(rootPath, parent) {
		dirs = append(dirs, parent)
	}
	stem := strings.TrimSuffix(filepath.Base(mediaPath), filepath.Ext(mediaPath))

	candidates := []string{
		filepath.Join(dir, stem+".nfo"),
		filepath.Join(dir, "movie.nfo"),
	}
	for _, d := range dirs {
		candidates = append(candidates, filepath.Join(d, "tvshow.nfo"))
		for _, n := range posterSidecarNames {
			candidates = append(candidates, filepath.Join(d, n))
		}
		for _, n := range backdropSidecarNames {
			candidates = append(candidates, filepath.Join(d, n))
		}
	}
	stemLower := strings.ToLower(stem)
	for _, name := range src.subtitles(dir) {
		if isSubtitleSidecarFor(stemLower, name) {
			candidates = append(candidates, filepath.Join(dir, name))
		}
	}
	sort.Strings(candidates)

	h := fnv.New64a()
	prev := ""
	for _, p := range candidates {
		if p == prev {
			continue
		}
		prev = p
		st, ok := src.stat(p)
		if !ok {
			continue
		}
		fmt.Fprintf(h, "%s\x00%d\x00%d\x00", p, st.size, st.mtime)
	}
	return fmt.Sprintf("%016x", h.Sum64())
}
