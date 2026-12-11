package stream

import (
	"testing"

	"github.com/LuneServer/lune/internal/store"
)

func TestFallbackSkipsSubtitlesInTheAudioLanguage(t *testing.T) {
	subs := []SubtitleStreamDTO{{Index: 0, Language: "ko"}, {Index: 1, Language: ""}}
	prefs := store.UserPreferences{SubtitleLanguage: "en"}
	if sel := selectPreferredSubtitle(subs, "ko", prefs, false); sel == nil || *sel != 1 {
		t.Fatalf("expected the untagged track, got %v", sel)
	}
	if sel := selectPreferredSubtitle(subs[:1], "ko", prefs, false); sel != nil {
		t.Fatalf("expected no subtitles when only Korean ones exist, got %v", *sel)
	}
	prefs.SubtitlesEnabled = true
	if sel := selectPreferredSubtitle(subs[:1], "ko", prefs, false); sel == nil || *sel != 0 {
		t.Fatalf("always-on subtitles should still take the Korean track, got %v", sel)
	}
}

func TestAnimeAudioSelection(t *testing.T) {
	audio := []AudioTrackDTO{
		{Index: 0, Language: "ja", Default: true},
		{Index: 1, Language: "en"},
	}
	jaOnly := []AudioTrackDTO{{Index: 0, Language: "ja", Default: true}}
	enOnly := []AudioTrackDTO{{Index: 0, Language: "en", Default: true}}
	subs := []SubtitleStreamDTO{
		{Index: 0, Language: "en", Forced: true},
		{Index: 1, Language: "en"},
	}
	const signs, full = 0, 1

	// The goal setup: subtitles off for normal media, anime subbed.
	subbed := store.UserPreferences{SubtitleLanguage: "en", AnimeAudio: "subbed"}
	dubbed := store.UserPreferences{SubtitleLanguage: "en", AnimeAudio: "dubbed"}

	cases := []struct {
		name      string
		tracks    []AudioTrackDTO
		prefs     store.UserPreferences
		anime     bool
		wantAudio int
		wantSub   int // -1 = none
	}{
		{"anime subbed", audio, subbed, true, 0, full},
		{"anime with nothing stored is subbed", []AudioTrackDTO{{Index: 0, Language: "en", Default: true}, {Index: 1, Language: "ja"}}, store.UserPreferences{SubtitleLanguage: "en"}, true, 1, full},
		{"anime subbed ignores global en audio", audio, store.UserPreferences{AudioLanguage: "en", SubtitleLanguage: "en", AnimeAudio: "subbed"}, true, 0, full},
		{"anime subbed with only an English track", enOnly, subbed, true, 0, signs},
		{"anime dubbed", audio, dubbed, true, 1, signs},
		{"anime dubbed ignores subtitles_enabled", audio, store.UserPreferences{SubtitleLanguage: "en", SubtitlesEnabled: true, AnimeAudio: "dubbed"}, true, 1, signs},
		{"anime dubbed with old ja audio pref", audio, store.UserPreferences{AudioLanguage: "ja", SubtitleLanguage: "en", AnimeAudio: "dubbed"}, true, 1, signs},
		{"anime dubbed without a dub keeps full subs", jaOnly, dubbed, true, 0, full},
		{"movie not affected by subbed", enOnly, subbed, false, 0, signs},
		{"movie subtitles_enabled still works", enOnly, store.UserPreferences{SubtitleLanguage: "en", SubtitlesEnabled: true, AnimeAudio: "dubbed"}, false, 0, full},
		{"foreign movie turns on full subtitles", audio, dubbed, false, 0, full},
		{"foreign movie with English audio preference", audio, store.UserPreferences{AudioLanguage: "en", SubtitleLanguage: "en"}, false, 1, signs},
		{"untagged audio leaves subtitles off", []AudioTrackDTO{{Index: 0, Language: "und", Default: true}}, store.UserPreferences{SubtitleLanguage: "en"}, false, 0, signs},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			aIdx, aLang := selectPreferredAudio(tc.tracks, nil, tc.prefs, tc.anime, subs)
			if aIdx == nil || *aIdx != tc.wantAudio {
				t.Fatalf("audio = %v, want %d", aIdx, tc.wantAudio)
			}
			sIdx := selectPreferredSubtitle(subs, aLang, tc.prefs, tc.anime)
			got := -1
			if sIdx != nil {
				got = *sIdx
			}
			if got != tc.wantSub {
				t.Fatalf("subtitle = %d, want %d", got, tc.wantSub)
			}
		})
	}
}

func TestSubbedFallsBackWithoutReadableSubtitles(t *testing.T) {
	dual := []AudioTrackDTO{
		{Index: 0, Language: "ja", Default: true},
		{Index: 1, Language: "en"},
	}
	subbed := store.UserPreferences{SubtitleLanguage: "en", AnimeAudio: "subbed"}

	cases := []struct {
		name      string
		tracks    []AudioTrackDTO
		subs      []SubtitleStreamDTO
		wantAudio int
	}{
		{"English subtitles: Japanese", dual, []SubtitleStreamDTO{{Index: 0, Language: "en"}}, 0},
		{"untagged subtitles: Japanese", dual, []SubtitleStreamDTO{{Index: 0, Language: ""}}, 0},
		{"no subtitles: English dub", dual, nil, 1},
		{"only Signs & Songs: English dub", dual, []SubtitleStreamDTO{{Index: 0, Language: "en", Forced: true}}, 1},
		{"only burn-in subtitles: English dub", dual, []SubtitleStreamDTO{{Index: 0, Language: "en", RequiresBurnIn: true}}, 1},
		{"only other-language subtitles: English dub", dual, []SubtitleStreamDTO{{Index: 0, Language: "de"}}, 1},
		{"no subtitles and no dub: default track", []AudioTrackDTO{{Index: 0, Language: "ja", Default: true}}, nil, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			idx, _ := selectPreferredAudio(tc.tracks, nil, subbed, true, tc.subs)
			if idx == nil || *idx != tc.wantAudio {
				t.Fatalf("audio = %v, want %d", idx, tc.wantAudio)
			}
		})
	}
}

func TestPerSeriesTrackPreferenceOverrides(t *testing.T) {
	audio := []AudioTrackDTO{
		{Index: 1, Language: "ja", Title: "Japanese", Default: true},
		{Index: 2, Language: "en", Title: "English 5.1"},
		{Index: 3, Language: "en", Title: "Director Commentary"},
	}
	subs := []SubtitleStreamDTO{
		{Index: 0, Language: "en", Label: "English (Signs & Songs)", Forced: true},
		{Index: 1, Language: "en", Label: "English · Full"},
		{Index: 2, Language: "es", Label: "Spanish"},
		{Index: 3, Language: "en", Label: "English PGS", RequiresBurnIn: true},
	}

	globalSubbed := store.UserPreferences{
		AudioLanguage:    "en",
		SubtitleLanguage: "en",
		SubtitlesEnabled: true,
		AnimeAudio:       "subbed",
	}

	// 1. Series audio memory ("en") overrides global anime_audio="subbed", skipping commentary track.
	spDub := &store.SeriesTrackPreference{AudioLanguage: "en"}
	aIdx, aLang := selectPreferredAudioWithSeries(audio, nil, globalSubbed, spDub, true, subs)
	if aIdx == nil || *aIdx != 2 || aLang != "en" {
		t.Fatalf("series dub override: got (%v, %q), want (2, en)", aIdx, aLang)
	}
	// With no subtitle override set, English audio naturally picks Forced/Signs track (index 0).
	sIdx := selectPreferredSubtitleWithSeries(subs, aLang, globalSubbed, spDub, true)
	if sIdx == nil || *sIdx != 0 {
		t.Fatalf("series dub default subtitle: got %v, want 0 (Signs & Songs)", sIdx)
	}

	// 2. Series subtitle_mode="off" overrides global subtitles_enabled=true and anime_audio="subbed".
	spOff := &store.SeriesTrackPreference{AudioLanguage: "ja", SubtitleMode: "off"}
	aIdx, aLang = selectPreferredAudioWithSeries(audio, nil, globalSubbed, spOff, true, subs)
	if aIdx == nil || *aIdx != 1 || aLang != "ja" {
		t.Fatalf("series ja override: got (%v, %q), want (1, ja)", aIdx, aLang)
	}
	if sIdx := selectPreferredSubtitleWithSeries(subs, aLang, globalSubbed, spOff, true); sIdx != nil {
		t.Fatalf("series subtitle_mode=off: got %d, want nil", *sIdx)
	}

	// 3. Series subtitle_mode="track" selects exact remembered language (Spanish) even with Japanese audio.
	spSpanish := &store.SeriesTrackPreference{
		SubtitleMode:     "track",
		SubtitleLanguage: "es",
	}
	if sIdx := selectPreferredSubtitleWithSeries(subs, "ja", globalSubbed, spSpanish, true); sIdx == nil || *sIdx != 2 {
		t.Fatalf("series Spanish subtitle override: got %v, want 2", sIdx)
	}

	// 4. Series subtitle_mode="track" with forced=true picks Forced/Signs track.
	spForced := &store.SeriesTrackPreference{
		SubtitleMode:     "track",
		SubtitleLanguage: "en",
		SubtitleForced:   true,
	}
	if sIdx := selectPreferredSubtitleWithSeries(subs, "ja", globalSubbed, spForced, true); sIdx == nil || *sIdx != 0 {
		t.Fatalf("series forced subtitle override: got %v, want 0", sIdx)
	}

	// 5. Series audio_title disambiguates multiple tracks of the same language (e.g., Commentary).
	spCommentary := &store.SeriesTrackPreference{
		AudioLanguage: "en",
		AudioTitle:    "Director Commentary",
	}
	if aIdx, _ := selectPreferredAudioWithSeries(audio, nil, globalSubbed, spCommentary, false, subs); aIdx == nil || *aIdx != 3 {
		t.Fatalf("series audio_title override: got %v, want 3", aIdx)
	}

	// 6. Explicit audio_stream_index still wins over series memory.
	explicit := 1
	if aIdx, _ := selectPreferredAudioWithSeries(audio, &explicit, globalSubbed, spDub, true, subs); aIdx == nil || *aIdx != 1 {
		t.Fatalf("explicit audio index should win over series pref: got %v, want 1", aIdx)
	}

	// 7. Missing remembered language falls back cleanly to global preference.
	spMissing := &store.SeriesTrackPreference{AudioLanguage: "fr"}
	if aIdx, _ := selectPreferredAudioWithSeries(audio, nil, globalSubbed, spMissing, true, subs); aIdx == nil || *aIdx != 1 {
		t.Fatalf("missing series audio language should fall back to anime subbed ja (1), got %v", aIdx)
	}
}
