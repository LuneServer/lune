package library

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestIgnoreMatcherBasicPatterns(t *testing.T) {
	root := t.TempDir()
	patterns := []string{
		"",
		"   ",
		"# comment line",
		`\#literal-hash.mkv`,
		`\!literal-bang.mkv`,
		"Extras/",
		"Featurettes/",
		"*.sample.mkv",
		"*trailer*",
		"/RootOnly/",
		"sub/specific.mkv",
		"**/bonus/**",
		"deep/**/clip.mp4",
		"ep[0-9]?.mkv",
		"keep[!0-9].mkv",
		"NegDir/**",
		"!NegDir/keep.mkv",
		"*.tmp",
		"!important.tmp",
		"SkippedDir/",
		"!SkippedDir/never-reincluded.mkv",
	}
	m := NewIgnoreMatcher(root, patterns)

	cases := []struct {
		rel   string
		isDir bool
		want  bool
	}{
		// Comments & escaped leading chars
		{"# comment line", false, false},
		{"#literal-hash.mkv", false, true},
		{"!literal-bang.mkv", false, true},

		// Trailing / is directory-only, case-insensitive, matches at any depth
		{"Extras", true, true},
		{"EXTRAS", true, true},
		{"Movies/Interstellar/Extras", true, true},
		{"Extras", false, false},                               // file named Extras is NOT ignored by Extras/
		{"Movies/Interstellar/Extras/behind.mkv", false, true}, // parent dir Extras is ignored
		{"Shows/Show/Featurettes", true, true},

		// Basename globs at any depth, case-insensitive
		{"clip.sample.mkv", false, true},
		{"Movies/Dune/Dune.SAMPLE.MKV", false, true},
		{"Movies/Dune/Dune-Trailer.mp4", false, true},
		{"Movies/Dune/Trailers", true, true},
		{"Movies/Dune/Dune.mkv", false, false},

		// Leading / anchors to base directory
		{"RootOnly", true, true},
		{"rootonly/a.mkv", false, true},
		{"Movies/RootOnly", true, false},

		// Relative path with /
		{"sub/specific.mkv", false, true},
		{"other/sub/specific.mkv", false, false},

		// ** matching zero or more segments
		{"bonus", true, false}, // trailing /** matches inside, not dir itself
		{"bonus/clip.mkv", false, true},
		{"Show/Season 1/Bonus/making-of.mkv", false, true},
		{"deep/clip.mp4", false, true},
		{"deep/a/b/c/clip.mp4", false, true},
		{"other/deep/clip.mp4", false, false},

		// ? and [...] character classes
		{"ep1a.mkv", false, true},
		{"ep9Z.mkv", false, true},
		{"epaa.mkv", false, false},
		{"ep1.mkv", false, false},
		{"keepX.mkv", false, true},
		{"keep5.mkv", false, false},

		// Negation with /** vs skipped directory
		{"NegDir", true, false},
		{"NegDir/drop.mkv", false, true},
		{"NegDir/keep.mkv", false, false},
		{"foo.tmp", false, true},
		{"important.tmp", false, false},

		// Standard gitignore: once a parent dir is ignored, children stay ignored
		{"SkippedDir", true, true},
		{"SkippedDir/never-reincluded.mkv", false, true},
	}

	for _, tc := range cases {
		full := filepath.Join(root, filepath.FromSlash(tc.rel))
		got := m.MatchPath(full, tc.isDir)
		if got != tc.want {
			t.Errorf("MatchPath(%q, isDir=%v) = %v, want %v", tc.rel, tc.isDir, got, tc.want)
		}
	}
}

func TestIgnoreMatcherCascadingLuneignore(t *testing.T) {
	root := t.TempDir()
	showA := filepath.Join(root, "ShowA")
	showB := filepath.Join(root, "ShowB")
	_ = os.MkdirAll(filepath.Join(showA, "Specials"), 0o755)
	_ = os.MkdirAll(filepath.Join(showB, "Specials"), 0o755)

	// Root .luneignore with CRLF + BOM.
	rootIgnore := "\xef\xbb\xbf# root rules\r\n*.trailer.mkv\r\n"
	if err := os.WriteFile(filepath.Join(root, IgnoreFileName), []byte(rootIgnore), 0o644); err != nil {
		t.Fatal(err)
	}
	// Child .luneignore in ShowA ignores Specials/ and un-ignores a specific trailer.
	childIgnore := "Specials/\n!hero.trailer.mkv\n"
	if err := os.WriteFile(filepath.Join(showA, IgnoreFileName), []byte(childIgnore), 0o644); err != nil {
		t.Fatal(err)
	}

	m := NewIgnoreMatcher(root, []string{"*.nfo-skip"})
	_ = m.EnterDir(root)

	if !m.MatchEntry(filepath.Join(root, "movie.trailer.mkv"), false) {
		t.Fatal("expected root .luneignore to ignore movie.trailer.mkv")
	}

	// Enter ShowA: child rules apply.
	_ = m.EnterDir(showA)
	if !m.MatchEntry(filepath.Join(showA, "Specials"), true) {
		t.Fatal("expected ShowA/Specials to be ignored by ShowA/.luneignore")
	}
	if m.MatchEntry(filepath.Join(showA, "hero.trailer.mkv"), false) {
		t.Fatal("expected ShowA/.luneignore negation to re-include hero.trailer.mkv")
	}
	if !m.MatchEntry(filepath.Join(showA, "other.trailer.mkv"), false) {
		t.Fatal("expected root rule to still ignore ShowA/other.trailer.mkv")
	}

	// Enter ShowB: ShowA's scope must be popped!
	_ = m.EnterDir(showB)
	if m.MatchEntry(filepath.Join(showB, "Specials"), true) {
		t.Fatal("ShowA/.luneignore must not affect sibling ShowB/Specials")
	}
	if !m.MatchEntry(filepath.Join(showB, "hero.trailer.mkv"), false) {
		t.Fatal("ShowA negation must not affect sibling ShowB/hero.trailer.mkv")
	}

	// NewIgnoreMatcherForPath loads ancestor .luneignore files for standalone queries.
	mPath := NewIgnoreMatcherForPath(root, nil, filepath.Join(showA, "hero.trailer.mkv"))
	if mPath.MatchPath(filepath.Join(showA, "hero.trailer.mkv"), false) {
		t.Fatal("NewIgnoreMatcherForPath should apply ShowA negation")
	}
	if !mPath.MatchPath(filepath.Join(showA, "Specials", "ep0.mkv"), false) {
		t.Fatal("NewIgnoreMatcherForPath should ignore ShowA/Specials/ep0.mkv")
	}
}

func TestIgnoreMatcherMalformedGlobAndSizeCap(t *testing.T) {
	// Malformed character class must match literal '[' without panicking.
	m := NewIgnoreMatcher("/media", []string{"[unclosed.mkv"})
	if !m.MatchPath("/media/[unclosed.mkv", false) {
		t.Fatal("expected malformed [ to match literal '['")
	}
	if m.MatchPath("/media/unclosed.mkv", false) {
		t.Fatal("unexpected match without '['")
	}

	// Oversized .luneignore is capped at MaxIgnoreFileBytes.
	root := t.TempDir()
	pad := strings.Repeat("# padding line\n", (MaxIgnoreFileBytes/15)+10)
	content := pad + "after-cap.mkv\n"
	if err := os.WriteFile(filepath.Join(root, IgnoreFileName), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	m2 := NewIgnoreMatcher(root, nil)
	_ = m2.EnterDir(root)
	if m2.MatchEntry(filepath.Join(root, "after-cap.mkv"), false) {
		t.Fatal("expected rule beyond MaxIgnoreFileBytes not to be read")
	}
}
