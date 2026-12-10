package library

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// maxMediaFolders caps one folder listing so a huge directory cannot flood the response.
const maxMediaFolders = 500

// MediaFolder is a subfolder offered as a library root.
type MediaFolder struct {
	Name string
	Path string
	// LibraryID/LibraryName name the library already rooted at this folder, if any.
	LibraryID   string
	LibraryName string
	// HasChildren reports whether the folder has visible subfolders to browse into.
	HasChildren bool
}

// MediaFolderListing is one level of the media directory tree.
type MediaFolderListing struct {
	Root       string // the configured media root (LUNE_MEDIA_DIR), absolute
	RootExists bool
	Path       string // the listed folder, absolute
	Parent     string // parent folder while Path is below Root, otherwise empty
	Folders    []MediaFolder
	Truncated  bool
}

// ErrOutsideMediaRoot is returned for a path that is not the media root or below it.
var ErrOutsideMediaRoot = errors.New("path is outside the media directory")

// skipBrowseDir reports folders that scans skip as well (hidden, Synology, recycle bins).
func skipBrowseDir(name string) bool {
	return strings.HasPrefix(name, ".") || name == "@eaDir" || name == "#recycle"
}

// ListMediaFolders lists the subfolders of path (the media root when empty), which must be
// mediaRoot or a folder below it. Symlinks to folders count as folders.
func (s *Service) ListMediaFolders(ctx context.Context, mediaRoot, path string) (MediaFolderListing, error) {
	root, err := filepath.Abs(strings.TrimSpace(mediaRoot))
	if err != nil {
		return MediaFolderListing{}, err
	}
	target := root
	if p := strings.TrimSpace(path); p != "" {
		if !filepath.IsAbs(p) {
			return MediaFolderListing{}, fmt.Errorf("%w: path must be absolute", ErrInvalidPath)
		}
		target = filepath.Clean(p)
	}
	if !isSubpath(root, target) {
		return MediaFolderListing{}, ErrOutsideMediaRoot
	}

	out := MediaFolderListing{Root: root, Path: target, Folders: []MediaFolder{}}
	if target != root {
		out.Parent = filepath.Dir(target)
	}
	if info, err := os.Stat(root); err == nil && info.IsDir() {
		out.RootExists = true
	} else if target == root {
		return out, nil
	}

	entries, err := os.ReadDir(target)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return MediaFolderListing{}, fmt.Errorf("%w: directory does not exist: %s", ErrNotFound, target)
		}
		return MediaFolderListing{}, err
	}

	libs, err := s.store.ListLibraries(ctx)
	if err != nil {
		return MediaFolderListing{}, err
	}
	byRoot := make(map[string]int, len(libs))
	for i, l := range libs {
		for _, p := range l.AllPaths() {
			byRoot[filepath.Clean(p)] = i
		}
	}

	for _, e := range entries {
		name := e.Name()
		if skipBrowseDir(name) {
			continue
		}
		full := filepath.Join(target, name)
		if !e.IsDir() {
			if e.Type()&os.ModeSymlink == 0 {
				continue
			}
			if info, err := os.Stat(full); err != nil || !info.IsDir() {
				continue
			}
		}
		if len(out.Folders) == maxMediaFolders {
			out.Truncated = true
			break
		}
		f := MediaFolder{Name: name, Path: full, HasChildren: hasVisibleSubfolder(full)}
		if i, ok := byRoot[full]; ok {
			f.LibraryID, f.LibraryName = libs[i].ID, libs[i].Name
		}
		out.Folders = append(out.Folders, f)
	}
	sort.Slice(out.Folders, func(i, j int) bool {
		return strings.ToLower(out.Folders[i].Name) < strings.ToLower(out.Folders[j].Name)
	})
	return out, nil
}

func hasVisibleSubfolder(dir string) bool {
	f, err := os.Open(dir)
	if err != nil {
		return false
	}
	defer f.Close()
	for {
		entries, err := f.ReadDir(64)
		for _, e := range entries {
			if e.IsDir() && !skipBrowseDir(e.Name()) {
				return true
			}
		}
		if err != nil {
			return false
		}
	}
}
