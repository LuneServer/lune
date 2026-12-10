package library

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

const (
	// IgnoreFileName is the per-directory ignore rules file (gitignore-style).
	IgnoreFileName = ".luneignore"
	// MaxIgnoreFileBytes caps how much of a .luneignore file is read defensively.
	MaxIgnoreFileBytes = 64 * 1024
	// MaxLibraryIgnorePatterns caps per-library ignore patterns configured via the API/UI.
	MaxLibraryIgnorePatterns = 200
	// MaxIgnorePatternLength caps the length of a single ignore pattern.
	MaxIgnorePatternLength = 512
)

type ignoreRule struct {
	negate       bool
	dirOnly      bool
	basenameOnly bool
	basePattern  string
	segments     []string
}

type ignoreScope struct {
	baseDir string
	rules   []ignoreRule
}

// IgnoreMatcher evaluates hierarchical .gitignore-style ignore rules scoped to a library root.
// Rules come from both per-library configuration (rooted at rootDir) and cascading .luneignore
// files in rootDir or any descendant directory. Matching is case-insensitive.
type IgnoreMatcher struct {
	rootDir string
	scopes  []ignoreScope
}

// NewIgnoreMatcher creates an IgnoreMatcher rooted at rootDir with the library's configured patterns.
func NewIgnoreMatcher(rootDir string, patterns []string) *IgnoreMatcher {
	cleanRoot := filepath.Clean(rootDir)
	m := &IgnoreMatcher{rootDir: cleanRoot}
	if rules := parseIgnorePatterns(patterns); len(rules) > 0 {
		m.scopes = append(m.scopes, ignoreScope{baseDir: cleanRoot, rules: rules})
	}
	return m
}

// NewIgnoreMatcherForPath creates an IgnoreMatcher rooted at rootDir, populated with libPatterns
// and every .luneignore file along the directory chain from rootDir down to targetPath's parent.
func NewIgnoreMatcherForPath(rootDir string, libPatterns []string, targetPath string) *IgnoreMatcher {
	cleanRoot := filepath.Clean(rootDir)
	m := NewIgnoreMatcher(cleanRoot, libPatterns)
	m.EnterDir(cleanRoot)

	cleanTarget := filepath.Clean(targetPath)
	rel, ok := relSlashPath(cleanRoot, cleanTarget)
	if !ok || rel == "" || rel == "." {
		return m
	}
	segs := strings.Split(rel, "/")
	cur := cleanRoot
	// Load .luneignore from every ancestor directory strictly above targetPath.
	for i := 0; i < len(segs)-1; i++ {
		cur = filepath.Join(cur, segs[i])
		m.EnterDir(cur)
	}
	return m
}

// PopTo discards any child .luneignore scopes whose base directory is not an ancestor of (or equal to) dir.
func (m *IgnoreMatcher) PopTo(dir string) {
	if m == nil {
		return
	}
	cleanDir := filepath.Clean(dir)
	for len(m.scopes) > 0 {
		top := m.scopes[len(m.scopes)-1]
		if top.baseDir == m.rootDir || isSubpath(top.baseDir, cleanDir) {
			break
		}
		m.scopes = m.scopes[:len(m.scopes)-1]
	}
}

// EnterDir pops scopes outside dir and loads an optional .luneignore file inside dir.
// Missing or unreadable .luneignore files are silently ignored (the error is returned for debug logging).
func (m *IgnoreMatcher) EnterDir(dir string) error {
	if m == nil {
		return nil
	}
	cleanDir := filepath.Clean(dir)
	m.PopTo(cleanDir)
	rules, err := loadIgnoreFile(cleanDir)
	if len(rules) > 0 {
		m.scopes = append(m.scopes, ignoreScope{baseDir: cleanDir, rules: rules})
	}
	return err
}

// MatchEntry evaluates the currently loaded scope stack against fullPath without re-checking
// ancestor directories. Use this during a top-down WalkDir where ignored directories are already
// skipped with filepath.SkipDir.
func (m *IgnoreMatcher) MatchEntry(fullPath string, isDir bool) bool {
	if m == nil || len(m.scopes) == 0 {
		return false
	}
	cleanPath := filepath.Clean(fullPath)
	if cleanPath == m.rootDir {
		return false
	}
	ignored := false
	for _, scope := range m.scopes {
		rel, ok := relSlashPath(scope.baseDir, cleanPath)
		if !ok || rel == "" || rel == "." {
			continue
		}
		lowerRel := strings.ToLower(rel)
		segs := strings.Split(lowerRel, "/")
		base := segs[len(segs)-1]
		for _, rule := range scope.rules {
			if rule.matches(base, segs, isDir) {
				ignored = !rule.negate
			}
		}
	}
	return ignored
}

// MatchPath reports whether fullPath (or any of its ancestor directories below rootDir) is ignored.
// Consistent with .gitignore semantics, once an ancestor directory is ignored, descendants inside
// it are also ignored even if a later negation rule matches the descendant.
func (m *IgnoreMatcher) MatchPath(fullPath string, isDir bool) bool {
	if m == nil || len(m.scopes) == 0 {
		return false
	}
	cleanPath := filepath.Clean(fullPath)
	rel, ok := relSlashPath(m.rootDir, cleanPath)
	if !ok || rel == "" || rel == "." {
		return false
	}
	segs := strings.Split(rel, "/")
	cur := m.rootDir
	for i := 0; i < len(segs)-1; i++ {
		cur = filepath.Join(cur, segs[i])
		if m.MatchEntry(cur, true) {
			return true
		}
	}
	return m.MatchEntry(cleanPath, isDir)
}

func loadIgnoreFile(dir string) ([]ignoreRule, error) {
	path := filepath.Join(dir, IgnoreFileName)
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	defer f.Close()

	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if info.IsDir() {
		return nil, nil
	}
	data, err := io.ReadAll(io.LimitReader(f, MaxIgnoreFileBytes))
	if err != nil {
		return nil, err
	}
	// Strip UTF-8 BOM if present.
	data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
	lines := strings.Split(string(data), "\n")
	return parseIgnorePatterns(lines), nil
}

func parseIgnorePatterns(lines []string) []ignoreRule {
	if len(lines) == 0 {
		return nil
	}
	rules := make([]ignoreRule, 0, len(lines))
	for _, raw := range lines {
		if rule, ok := parseIgnorePattern(raw); ok {
			rules = append(rules, rule)
		}
	}
	return rules
}

func parseIgnorePattern(raw string) (ignoreRule, bool) {
	s := strings.TrimSuffix(raw, "\r")
	s = trimUnescapedTrailingSpaces(s)
	if strings.TrimSpace(s) == "" {
		return ignoreRule{}, false
	}
	if strings.HasPrefix(s, "#") {
		return ignoreRule{}, false
	}

	var rule ignoreRule
	if strings.HasPrefix(s, "!") {
		rule.negate = true
		s = s[1:]
	}
	if strings.HasPrefix(s, `\#`) || strings.HasPrefix(s, `\!`) {
		s = s[1:]
	}
	if s == "" {
		return ignoreRule{}, false
	}

	if strings.HasSuffix(s, "/") {
		rule.dirOnly = true
		s = strings.TrimRight(s, "/")
		if s == "" {
			return ignoreRule{}, false
		}
	}

	anchored := false
	if strings.HasPrefix(s, "/") {
		anchored = true
		s = strings.TrimLeft(s, "/")
		if s == "" {
			return ignoreRule{}, false
		}
	}

	s = strings.ToLower(s)
	if !anchored && !strings.Contains(s, "/") {
		rule.basenameOnly = true
		rule.basePattern = s
		return rule, true
	}

	rawSegs := strings.Split(s, "/")
	segs := make([]string, 0, len(rawSegs))
	for _, seg := range rawSegs {
		if seg != "" {
			segs = append(segs, seg)
		}
	}
	if len(segs) == 0 {
		return ignoreRule{}, false
	}
	rule.segments = segs
	return rule, true
}

func trimUnescapedTrailingSpaces(s string) string {
	for len(s) > 0 && s[len(s)-1] == ' ' {
		bs := 0
		for i := len(s) - 2; i >= 0 && s[i] == '\\'; i-- {
			bs++
		}
		if bs%2 == 1 {
			return s[:len(s)-2] + " "
		}
		s = s[:len(s)-1]
	}
	return s
}

func (r ignoreRule) matches(base string, segs []string, isDir bool) bool {
	if r.dirOnly && !isDir {
		return false
	}
	if r.basenameOnly {
		return matchGlobSegment(r.basePattern, base)
	}
	return matchGlobSegments(r.segments, segs)
}

func relSlashPath(baseDir, target string) (string, bool) {
	rel, err := filepath.Rel(baseDir, target)
	if err != nil {
		return "", false
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", false
	}
	return filepath.ToSlash(rel), true
}

// matchGlobSegments matches /-separated pattern segments (supporting **) against /-separated path segments.
func matchGlobSegments(patSegs, pathSegs []string) bool {
	pn, sn := len(patSegs), len(pathSegs)
	// memo values: 0 = unvisited, 1 = false, 2 = true
	memo := make([]uint8, (pn+1)*(sn+1))
	var dp func(pi, si int) bool
	dp = func(pi, si int) bool {
		idx := pi*(sn+1) + si
		if v := memo[idx]; v != 0 {
			return v == 2
		}
		var res bool
		switch {
		case pi == pn:
			res = si == sn
		case patSegs[pi] == "**":
			if pi == pn-1 {
				// Trailing /** matches everything inside (at least 1 segment), not the directory itself.
				res = si < sn
			} else {
				// Leading **/ or middle /**/ matches zero or more segments.
				res = dp(pi+1, si) || (si < sn && dp(pi, si+1))
			}
		case si < sn && matchGlobSegment(patSegs[pi], pathSegs[si]):
			res = dp(pi+1, si+1)
		default:
			res = false
		}
		if res {
			memo[idx] = 2
		} else {
			memo[idx] = 1
		}
		return res
	}
	return dp(0, 0)
}

// matchGlobSegment matches a single path segment against a gitignore glob pattern
// supporting *, ?, [...] character classes (including [!...] / [^...] and a-z ranges),
// and backslash escapes. Both inputs are expected to be lowercased.
func matchGlobSegment(pattern, name string) bool {
	p := []rune(pattern)
	n := []rune(name)
	pn, nn := len(p), len(n)
	memo := make([]uint8, (pn+1)*(nn+1))

	var dp func(pi, ni int) bool
	dp = func(pi, ni int) bool {
		idx := pi*(nn+1) + ni
		if v := memo[idx]; v != 0 {
			return v == 2
		}
		var res bool
		switch {
		case pi == pn:
			res = ni == nn
		case p[pi] == '*':
			// Collapse consecutive '*' runes.
			nextP := pi + 1
			for nextP < pn && p[nextP] == '*' {
				nextP++
			}
			res = dp(nextP, ni) || (ni < nn && dp(nextP-1, ni+1))
		case ni == nn:
			res = false
		case p[pi] == '?':
			res = dp(pi+1, ni+1)
		case p[pi] == '\\':
			if pi+1 < pn {
				res = p[pi+1] == n[ni] && dp(pi+2, ni+1)
			} else {
				res = n[ni] == '\\' && dp(pi+1, ni+1)
			}
		case p[pi] == '[':
			if matched, nextP, ok := matchCharClass(p, pi, n[ni]); ok {
				res = matched && dp(nextP, ni+1)
			} else {
				// Malformed character class without closing ']': match literal '['.
				res = n[ni] == '[' && dp(pi+1, ni+1)
			}
		default:
			res = p[pi] == n[ni] && dp(pi+1, ni+1)
		}
		if res {
			memo[idx] = 2
		} else {
			memo[idx] = 1
		}
		return res
	}
	return dp(0, 0)
}

func matchCharClass(p []rune, start int, ch rune) (matched bool, nextIdx int, ok bool) {
	i := start + 1
	if i >= len(p) {
		return false, 0, false
	}
	negate := false
	if p[i] == '!' || p[i] == '^' {
		negate = true
		i++
	}
	first := true
	found := false
	for i < len(p) {
		if p[i] == ']' && !first {
			if negate {
				return !found, i + 1, true
			}
			return found, i + 1, true
		}
		first = false
		lo := p[i]
		if lo == '\\' && i+1 < len(p) {
			i++
			lo = p[i]
		}
		// Check for range lo-hi.
		if i+2 < len(p) && p[i+1] == '-' && p[i+2] != ']' {
			i += 2
			hi := p[i]
			if hi == '\\' && i+1 < len(p) {
				i++
				hi = p[i]
			}
			if ch >= lo && ch <= hi {
				found = true
			}
		} else if ch == lo {
			found = true
		}
		i++
	}
	return false, 0, false
}
