package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

type dualAudioProber struct{}

func (dualAudioProber) Probe(_ context.Context, path string) (metadata.ProbeResult, error) {
	// Episode 2 swaps audio stream order relative to Episode 1 to prove language/title memory
	// follows the track across different stream layouts.
	streams := []metadata.StreamInfo{
		{Index: 0, Type: "video", Codec: "h264", Width: 1920, Height: 1080},
		{Index: 1, Type: "audio", Codec: "aac", Language: "jpn", Title: "Japanese", Channels: 2, Default: true},
		{Index: 2, Type: "audio", Codec: "aac", Language: "eng", Title: "English Dub", Channels: 2},
		{Index: 3, Type: "subtitle", Codec: "subrip", Language: "eng", Title: "English Full"},
		{Index: 4, Type: "subtitle", Codec: "subrip", Language: "eng", Title: "Signs & Songs", Forced: true},
	}
	if strings.Contains(path, "S01E02") {
		streams = []metadata.StreamInfo{
			{Index: 0, Type: "video", Codec: "h264", Width: 1920, Height: 1080},
			{Index: 1, Type: "audio", Codec: "aac", Language: "eng", Title: "English Dub", Channels: 2, Default: true},
			{Index: 2, Type: "audio", Codec: "aac", Language: "jpn", Title: "Japanese", Channels: 2},
			{Index: 3, Type: "subtitle", Codec: "subrip", Language: "eng", Title: "Signs & Songs", Forced: true},
			{Index: 4, Type: "subtitle", Codec: "subrip", Language: "eng", Title: "English Full"},
		}
	}
	return metadata.ProbeResult{
		Container:     "mkv",
		DurationMS:    1_400_000,
		VideoCodec:    "h264",
		VideoWidth:    1920,
		VideoHeight:   1080,
		AudioCodec:    "aac",
		AudioChannels: 2,
		Streams:       streams,
	}, nil
}

func TestPerSeriesTrackPreferencesAPI(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	for _, name := range []string{"Frieren - S01E01.mkv", "Frieren - S01E02.mkv"} {
		if err := os.WriteFile(filepath.Join(mediaRoot, name), []byte("fake-mkv-"+name), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, dualAudioProber{}, nil)
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer streamSvc.Shutdown()

	lib, err := libSvc.CreateLibrary(ctx, "Anime", "anime", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, err := libSvc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 2 {
		t.Fatalf("expected 2 episodes, got %d (err=%v)", len(items), err)
	}
	var ep1, ep2 store.MediaItem
	for _, it := range items {
		if strings.Contains(it.FilePath, "S01E01") {
			ep1 = it
		} else {
			ep2 = it
		}
	}

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "dan",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d body=%s", rec.Code, rec.Body.String())
	}
	cookie := rec.Result().Cookies()[0]

	// 1. Initially no override exists; default anime mode picks Japanese audio (stream 2 on ep2).
	q := url.Values{"library_id": {lib.ID}, "title": {ep1.SeriesTitle}}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/series/track-preferences?"+q.Encode(), nil, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET pref status=%d body=%s", rec.Code, rec.Body.String())
	}
	var initial SeriesTrackPrefDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &initial)
	if initial.HasOverride {
		t.Fatalf("expected has_override=false initially, got %+v", initial)
	}

	// 2. Save per-series audio="en" (English Dub) — partial update leaves subtitle_mode empty.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/series/track-preferences", map[string]any{
		"library_id":     lib.ID,
		"series_title":   ep1.SeriesTitle,
		"audio_language": "eng",
		"audio_title":    "English Dub",
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT audio pref status=%d body=%s", rec.Code, rec.Body.String())
	}
	var saved SeriesTrackPrefDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &saved)
	if !saved.HasOverride || saved.AudioLanguage != "en" || saved.AudioTitle != "English Dub" {
		t.Fatalf("unexpected saved audio pref: %+v", saved)
	}

	// 3. Partial update setting subtitle_mode="off" preserves audio_language="en".
	rec = doJSON(t, h, http.MethodPut, "/api/v1/series/track-preferences", map[string]any{
		"library_id":    lib.ID,
		"series_title":  ep1.SeriesTitle,
		"subtitle_mode": "off",
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT sub pref status=%d body=%s", rec.Code, rec.Body.String())
	}
	var merged SeriesTrackPrefDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &merged)
	if merged.AudioLanguage != "en" || merged.SubtitleMode != "off" {
		t.Fatalf("expected merged pref audio=en + sub=off, got %+v", merged)
	}

	// 4. Negotiating playback on Episode 2 (where English is stream index 1) honors the remembered
	//    per-series English audio and subtitles=off instead of global anime_audio=subbed!
	rec = doJSON(t, h, http.MethodPost, "/api/v1/items/"+ep2.ID+"/playback", map[string]any{
		"containers":   []string{"mkv", "mp4"},
		"video_codecs": []string{"h264"},
		"audio_codecs": []string{"aac"},
	}, cookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("playback ep2 status=%d body=%s", rec.Code, rec.Body.String())
	}
	var plan stream.PlaybackPlan
	_ = json.Unmarshal(rec.Body.Bytes(), &plan)
	if plan.SelectedAudioIndex == nil || *plan.SelectedAudioIndex != 1 {
		t.Fatalf("expected ep2 selected_audio_index=1 (English Dub), got %v", plan.SelectedAudioIndex)
	}
	if plan.SelectedSubtitleIndex != nil {
		t.Fatalf("expected ep2 selected_subtitle_index=nil (subtitles off), got %d", *plan.SelectedSubtitleIndex)
	}

	// 5. Clearing the series override returns 204 and restores default anime behavior.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/series/track-preferences?"+q.Encode(), nil, cookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE pref status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/series/track-preferences?"+q.Encode(), nil, cookie, "")
	var afterClear SeriesTrackPrefDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &afterClear)
	if afterClear.HasOverride {
		t.Fatalf("expected has_override=false after delete, got %+v", afterClear)
	}
}

func TestSubtitleUploadAndDeleteAPI(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	mediaRoot := t.TempDir()
	moviePath := filepath.Join(mediaRoot, "Inception (2010).mkv")
	if err := os.WriteFile(moviePath, []byte("fake-mkv"), 0o644); err != nil {
		t.Fatal(err)
	}

	authSvc := auth.NewService(db, nil)
	libSvc := library.NewService(db, stubProber{}, nil)
	libSvc.SetSubtitlesDir(filepath.Join(dataDir, "subtitles"))
	streamSvc, err := stream.NewService(ctx, db, dataDir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer streamSvc.Shutdown()

	lib, err := libSvc.CreateLibrary(ctx, "Movies", "movies", mediaRoot)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := libSvc.ScanSync(ctx, lib.ID, false); err != nil {
		t.Fatal(err)
	}
	items, _, err := libSvc.ListItems(ctx, store.MediaListFilter{LibraryID: lib.ID})
	if err != nil || len(items) != 1 {
		t.Fatalf("expected 1 movie, got %d (err=%v)", len(items), err)
	}
	item := items[0]

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		Library:   libSvc,
		Stream:    streamSvc,
		StartedAt: time.Now(),
	})

	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "dan",
		"password": "orbit-secret-99",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status=%d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// 1. Upload an English SRT sidecar subtitle.
	srtBody := []byte("1\n00:00:01,000 --> 00:00:03,500\nHello dream world!\n")
	req := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/subtitles/upload?filename=movie.en.srt&language=en", bytes.NewReader(srtBody))
	req.RemoteAddr = "198.51.100.77:55555"
	req.Header.Set("Content-Type", "application/octet-stream")
	req.AddCookie(adminCookie)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload SRT status=%d body=%s", rec.Code, rec.Body.String())
	}
	var uploadRes ItemSubtitlesMutationDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &uploadRes)
	if len(uploadRes.Subtitles) != 1 || uploadRes.Added == nil || uploadRes.Added.Language != "en" || uploadRes.Added.Format != "srt" {
		t.Fatalf("unexpected upload response: %+v", uploadRes)
	}

	// 2. Upload a Spanish forced ASS sidecar subtitle.
	assBody := []byte("[Script Info]\nTitle: Signs\n[Events]\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Hola\n")
	req2 := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/subtitles/upload?filename=signs.es.ass&language=es&forced=true", bytes.NewReader(assBody))
	req2.RemoteAddr = "198.51.100.77:55555"
	req2.Header.Set("Content-Type", "application/octet-stream")
	req2.AddCookie(adminCookie)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req2)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload ASS status=%d body=%s", rec.Code, rec.Body.String())
	}
	var uploadRes2 ItemSubtitlesMutationDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &uploadRes2)
	if len(uploadRes2.Subtitles) != 2 || uploadRes2.Added == nil || !uploadRes2.Added.Forced || uploadRes2.Added.Format != "ass" {
		t.Fatalf("unexpected ASS upload response: %+v", uploadRes2)
	}

	// 3. Reject binary payload upload and unsupported extension.
	binReq := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/subtitles/upload?filename=bad.srt&language=en", bytes.NewReader([]byte{0x00, 0x01, 0x02}))
	binReq.RemoteAddr = "198.51.100.77:55555"
	binReq.Header.Set("Content-Type", "application/octet-stream")
	binReq.AddCookie(adminCookie)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, binReq)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for binary subtitle upload, got %d", rec.Code)
	}

	extReq := httptest.NewRequest(http.MethodPost, "/api/v1/items/"+item.ID+"/subtitles/upload?filename=bad.exe&language=en", bytes.NewReader(srtBody))
	extReq.RemoteAddr = "198.51.100.77:55555"
	extReq.Header.Set("Content-Type", "application/octet-stream")
	extReq.AddCookie(adminCookie)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, extReq)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for unsupported format, got %d", rec.Code)
	}

	// 4. An admin sees each file's name, without its folder; other people don't see it at all.
	first := uploadRes2.Subtitles[0]
	if first.FileName == "" || strings.ContainsAny(first.FileName, `/\`) {
		t.Fatalf("file_name for an admin = %q; want a bare file name", first.FileName)
	}
	member := store.User{ID: "someone-else", Role: "user", AllLibraries: true}
	current, err := db.GetMediaItem(ctx, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, tr := range streamSvc.InspectItemTracks(ctx, member, current).Subtitles {
		if tr.FileName != "" {
			t.Fatalf("file_name shown to a member: %q", tr.FileName)
		}
	}

	// 5. A delete that names another file is refused and leaves both files.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/items/"+item.ID+"/subtitles/0?file_name=other.srt", nil, adminCookie, "")
	if rec.Code != http.StatusConflict {
		t.Fatalf("delete naming another file: status=%d; want 409", rec.Code)
	}
	if current, err = db.GetMediaItem(ctx, item.ID); err != nil || len(streamSvc.InspectItemTracks(ctx, member, current).Subtitles) != 2 {
		t.Fatalf("a refused delete changed the subtitles (err=%v)", err)
	}

	// 6. Delete the first sidecar subtitle -> 1 track remains.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/items/"+item.ID+"/subtitles/0?file_name="+url.QueryEscape(first.FileName), nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("delete subtitle status=%d body=%s", rec.Code, rec.Body.String())
	}
	var delRes ItemSubtitlesMutationDTO
	_ = json.Unmarshal(rec.Body.Bytes(), &delRes)
	if len(delRes.Subtitles) != 1 {
		t.Fatalf("expected 1 remaining subtitle after delete, got %+v", delRes.Subtitles)
	}
}
