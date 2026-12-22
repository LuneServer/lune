package store

import "strings"

// Buckets of a title index that are not a single letter.
const (
	// LetterSymbols holds titles sorted before A: digits and punctuation.
	LetterSymbols = "#"
	// LetterOther holds titles sorted after Z: accented first letters and other scripts.
	LetterOther = "other"
)

// TitleLetter is one run of a title-sorted list whose titles share a first letter.
type TitleLetter struct {
	Letter string // "A" to "Z", LetterSymbols or LetterOther
	Offset int    // position of the run's first title in the list
	Count  int
}

// SortsByTitle reports whether a list with this sort and text query is ordered by title.
func SortsByTitle(sort, query string) bool {
	return sort == "title" || (sort == "" && strings.TrimSpace(query) == "")
}

// TitleLetters indexes titles that are already in list order. The buckets follow SQLite's NOCASE
// collation, which compares bytes and folds only A to Z: "Élan" sorts after "Zodiac", so it belongs
// to LetterOther rather than E, and every bucket is one unbroken run.
func TitleLetters(titles []string) []TitleLetter {
	var out []TitleLetter
	for i, t := range titles {
		letter := titleLetter(t)
		if n := len(out); n > 0 && out[n-1].Letter == letter {
			out[n-1].Count++
			continue
		}
		out = append(out, TitleLetter{Letter: letter, Offset: i, Count: 1})
	}
	return out
}

func titleLetter(title string) string {
	if title == "" {
		return LetterSymbols
	}
	c := title[0]
	if 'A' <= c && c <= 'Z' {
		c += 'a' - 'A'
	}
	switch {
	case c < 'a':
		return LetterSymbols
	case c <= 'z':
		return strings.ToUpper(string(rune(c)))
	default:
		return LetterOther
	}
}
