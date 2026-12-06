package ratings

import "testing"

func TestSourceScore(t *testing.T) {
	f := func(v float64) *float64 { return &v }
	i := func(v int) *int { return &v }
	er := &ExternalRatingsDTO{IMDb: f(7.4), RTCritic: i(91), RTAudience: i(0), Metacritic: i(66)}
	cases := []struct {
		source string
		er     *ExternalRatingsDTO
		want   float64
		wantOK bool
	}{
		{"imdb", er, 7.4, true},
		{"rt_critic", er, 9.1, true},
		{"rt_audience", er, 0, false}, // zero counts as no score
		{"metacritic", er, 6.6, true},
		{"tmdb", er, 0, false},
		{"imdb", nil, 0, false},
		{"imdb", &ExternalRatingsDTO{RTCritic: i(80)}, 0, false}, // no fallback to another source
	}
	for _, tc := range cases {
		got, ok := SourceScore(tc.source, tc.er)
		if ok != tc.wantOK || (ok && (got < tc.want-1e-9 || got > tc.want+1e-9)) {
			t.Errorf("SourceScore(%s, %+v) = (%v, %v), want (%v, %v)", tc.source, tc.er, got, ok, tc.want, tc.wantOK)
		}
	}
}
