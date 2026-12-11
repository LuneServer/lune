package store

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Search text normalization shared by the catalog search index (search_index.go) and the
// query parser. Both sides of a comparison go through the same steps, so "Amélie",
// "Schindler's List", "S.W.A.T." and "Spider-Man" index as amelie / schindlers list / swat /
// spider man, and the user's query is folded the same way.

// foldSpecial expands letters that Unicode decomposition does not split into base + mark.
var foldSpecial = map[rune]string{
	'ß': "ss", 'æ': "ae", 'œ': "oe", 'ø': "o", 'ł': "l", 'đ': "d", 'ð': "d", 'þ': "th", 'ı': "i",
}

// foldText lowercases s and strips diacritics (NFD, dropping combining marks).
func foldText(s string) string {
	s = strings.ToLower(s)
	ascii := true
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			ascii = false
			break
		}
	}
	if ascii {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range norm.NFD.String(s) {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		if rep, ok := foldSpecial[r]; ok {
			b.WriteString(rep)
			continue
		}
		b.WriteRune(r)
	}
	return norm.NFC.String(b.String())
}

func isApostrophe(r rune) bool {
	switch r {
	case '\'', '’', '‘', 'ʼ', '`', '´':
		return true
	}
	return false
}

// tokenizeSearchText splits text into normalized word tokens:
//   - lowercase, diacritics folded;
//   - apostrophes join their word ("schindler's" -> "schindlers", "don't" -> "dont");
//   - "&" and "+" read as the word "and";
//   - dotted initialisms collapse ("s.w.a.t." -> "swat", "l.a." -> "la");
//   - every other non-letter/digit separates words.
func tokenizeSearchText(s string) []string {
	s = foldText(s)
	type piece struct {
		tok string
		sep rune // separator that ended the token (0 at end of input)
	}
	var pieces []piece
	var cur strings.Builder
	flush := func(sep rune) {
		if cur.Len() > 0 {
			pieces = append(pieces, piece{tok: cur.String(), sep: sep})
			cur.Reset()
		}
	}
	for _, r := range s {
		switch {
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			cur.WriteRune(r)
		case isApostrophe(r):
			// joins the word it sits in
		case r == '&' || r == '+':
			flush(r)
			pieces = append(pieces, piece{tok: "and", sep: ' '})
		default:
			flush(r)
		}
	}
	flush(0)

	if len(pieces) == 0 {
		return nil
	}
	out := make([]string, 0, len(pieces))
	for i := 0; i < len(pieces); i++ {
		p := pieces[i]
		// Collapse runs of single letters joined by dots: s.w.a.t -> swat.
		if utf8Len(p.tok) == 1 && p.sep == '.' && i+1 < len(pieces) && utf8Len(pieces[i+1].tok) == 1 {
			var b strings.Builder
			b.WriteString(p.tok)
			last := i
			for j := i + 1; j < len(pieces) && utf8Len(pieces[j].tok) == 1 && pieces[j-1].sep == '.'; j++ {
				b.WriteString(pieces[j].tok)
				last = j
			}
			out = append(out, b.String())
			i = last
			continue
		}
		out = append(out, p.tok)
	}
	return out
}

func utf8Len(s string) int {
	n := 0
	for range s {
		n++
	}
	return n
}

// searchStopwords are words a query may contain without requiring them in the title
// ("lord of the rings" still finds "The Lord of the Rings: The Two Towers" but also
// "Lord of Rings"); they only add to the score when present.
var searchStopwords = map[string]bool{
	"the": true, "a": true, "an": true, "of": true, "and": true,
}

// leadingArticles are skipped at the start of a title or query when deciding whether the
// title starts with, or exactly equals, the query ("matrix" is an exact match for
// "The Matrix").
var leadingArticles = map[string]bool{
	"the": true, "a": true, "an": true,
	"le": true, "la": true, "les": true, "l": true,
	"el": true, "los": true, "las": true, "il": true,
	"der": true, "die": true, "das": true,
}

// numberCanon maps number words and Roman numerals to digits so that "Rocky II", "Rocky 2",
// "Ocean's Eleven" and "Oceans 11" meet. Only exact token equality uses it (never prefix
// matching), so typing "v" still prefix-matches "vendetta".
var numberCanon = func() map[string]string {
	m := map[string]string{}
	words := []string{"zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
		"eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"}
	for i, w := range words {
		m[w] = strconv.Itoa(i)
	}
	romans := []string{"", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x",
		"xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx"}
	for i, r := range romans {
		if r != "" {
			m[r] = strconv.Itoa(i)
		}
	}
	return m
}()

// canonToken is the digit form of a number word or Roman numeral, else "".
func canonToken(t string) string {
	if c, ok := numberCanon[t]; ok {
		return c
	}
	if isDigits(t) {
		// "007" and "7" meet; keep "0" as is.
		trimmed := strings.TrimLeft(t, "0")
		if trimmed == "" {
			trimmed = "0"
		}
		return trimmed
	}
	return ""
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isLetters(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if !unicode.IsLetter(r) {
			return false
		}
	}
	return true
}

// hasUnspacedScript reports whether s contains Han, Hiragana or Katakana, scripts written
// without spaces between words, where a query may match the middle of a token.
func hasUnspacedScript(s string) bool {
	for _, r := range s {
		if unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana) {
			return true
		}
	}
	return false
}

// searchQuery is a parsed catalog search.
type searchQuery struct {
	Raw    string
	Tokens []string // normalized tokens, episode codes removed
	// Required marks tokens that must match; stopwords are optional unless the query has
	// nothing else.
	Required []bool
	// Year is a 1900–2099 token the query ends with or contains alongside other words: it
	// may name the release year ("dune 2021") rather than a title word ("blade runner 2049").
	YearIndex int // index into Tokens, or -1
	// Season / Episode target episodes when the query carries an episode code such as
	// "s02e03", "2x03", "season 2 episode 3" or "season 2" (-1 when absent).
	Season  int
	Episode int
}

var (
	reEpisodeCodeSE     = regexp.MustCompile(`\bs(\d{1,2}) ?e(\d{1,4})\b`)
	reEpisodeCodeX      = regexp.MustCompile(`\b(\d{1,2})x(\d{1,3})\b`)
	reEpisodeCodeLong   = regexp.MustCompile(`\bseason (\d{1,2}) (?:episode|ep|e) ?(\d{1,4})\b`)
	reSeasonOnlyLong    = regexp.MustCompile(`\bseason (\d{1,2})\b`)
	reSeasonOnlyShort   = regexp.MustCompile(`\bs(\d{1,2})\b`)
	reEpisodeAfterShort = regexp.MustCompile(`^ ?(?:e|ep|episode) ?(\d{1,4})\b`)
)

// parseSearchQuery normalizes raw user input into a searchQuery. It never fails; a query
// with no letters or digits has no tokens.
func parseSearchQuery(raw string) searchQuery {
	q := searchQuery{Raw: raw, YearIndex: -1, Season: -1, Episode: -1}
	// Episode codes are found on the token stream re-joined with single spaces, so
	// "S02E03", "s02.e03" and "Season 2, Episode 3" all read alike.
	text := strings.Join(tokenizeSearchText(raw), " ")

	cut := func(loc []int) {
		text = strings.TrimSpace(text[:loc[0]] + " " + text[loc[1]:])
	}
	atoi := func(s string) int { n, _ := strconv.Atoi(s); return n }
	if m := reEpisodeCodeSE.FindStringSubmatchIndex(text); m != nil {
		q.Season, q.Episode = atoi(text[m[2]:m[3]]), atoi(text[m[4]:m[5]])
		cut(m[:2])
	} else if m := reEpisodeCodeLong.FindStringSubmatchIndex(text); m != nil {
		q.Season, q.Episode = atoi(text[m[2]:m[3]]), atoi(text[m[4]:m[5]])
		cut(m[:2])
	} else if m := reEpisodeCodeX.FindStringSubmatchIndex(text); m != nil {
		q.Season, q.Episode = atoi(text[m[2]:m[3]]), atoi(text[m[4]:m[5]])
		cut(m[:2])
	} else if m := reSeasonOnlyLong.FindStringSubmatchIndex(text); m != nil {
		q.Season = atoi(text[m[2]:m[3]])
		rest := text[m[1]:]
		if e := reEpisodeAfterShort.FindStringSubmatchIndex(rest); e != nil {
			q.Episode = atoi(rest[e[2]:e[3]])
			m[1] += e[1]
		}
		cut(m[:2])
	} else if m := reSeasonOnlyShort.FindStringSubmatchIndex(text); m != nil && m[0] > 0 {
		// "s2" only after some title words ("dark s2"), never alone.
		q.Season = atoi(text[m[2]:m[3]])
		rest := text[m[1]:]
		if e := reEpisodeAfterShort.FindStringSubmatchIndex(rest); e != nil {
			q.Episode = atoi(rest[e[2]:e[3]])
			m[1] += e[1]
		}
		cut(m[:2])
	}

	if text != "" {
		q.Tokens = strings.Split(text, " ")
	}
	q.Required = make([]bool, len(q.Tokens))
	anyContent := false
	for i, t := range q.Tokens {
		if !searchStopwords[t] {
			q.Required[i] = true
			anyContent = true
		}
	}
	if !anyContent {
		for i := range q.Required {
			q.Required[i] = true
		}
	}
	if len(q.Tokens) > 1 {
		for i := len(q.Tokens) - 1; i >= 0; i-- {
			if isYearToken(q.Tokens[i]) {
				q.YearIndex = i
				break
			}
		}
	}
	return q
}

func isYearToken(t string) bool {
	if len(t) != 4 || !isDigits(t) {
		return false
	}
	y, _ := strconv.Atoi(t)
	return y >= 1900 && y <= 2099
}

// hasEpisodeTarget reports whether the query names a season or episode.
func (q searchQuery) hasEpisodeTarget() bool { return q.Season >= 0 || q.Episode >= 0 }

// editDistanceWithin returns the optimal-string-alignment (Damerau) distance between a and
// b when it is at most max, else max+1. Works on runes.
func editDistanceWithin(a, b []rune, max int) int {
	la, lb := len(a), len(b)
	if la-lb > max || lb-la > max {
		return max + 1
	}
	if la == 0 {
		return lb
	}
	if lb == 0 {
		return la
	}
	prev2 := make([]int, lb+1)
	prev := make([]int, lb+1)
	cur := make([]int, lb+1)
	for j := 0; j <= lb; j++ {
		prev[j] = j
	}
	for i := 1; i <= la; i++ {
		cur[0] = i
		rowMin := cur[0]
		for j := 1; j <= lb; j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			v := prev[j] + 1
			if c := cur[j-1] + 1; c < v {
				v = c
			}
			if c := prev[j-1] + cost; c < v {
				v = c
			}
			if i > 1 && j > 1 && a[i-1] == b[j-2] && a[i-2] == b[j-1] {
				if c := prev2[j-2] + 1; c < v {
					v = c
				}
			}
			cur[j] = v
			if v < rowMin {
				rowMin = v
			}
		}
		if rowMin > max {
			return max + 1
		}
		prev2, prev, cur = prev, cur, prev2
	}
	if prev[lb] > max {
		return max + 1
	}
	return prev[lb]
}

// typoBudget is how many edits a query token of n runes tolerates: none under 5 runes
// ("dark" never becomes "park"), one from 5, two from 9.
func typoBudget(n int) int {
	switch {
	case n >= 9:
		return 2
	case n >= 5:
		return 1
	}
	return 0
}
