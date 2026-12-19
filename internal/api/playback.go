package api

import (
	"context"
	"crypto/rand"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
)

type PlaybackRequestInput struct {
	ID   string `path:"id"`
	Body struct {
		Containers                   []string `json:"containers,omitempty" example:"[\"mp4\",\"webm\"]"`
		VideoCodecs                  []string `json:"video_codecs,omitempty" example:"[\"h264\",\"hevc\"]"`
		AudioCodecs                  []string `json:"audio_codecs,omitempty" example:"[\"aac\",\"opus\"]"`
		Supports10BitH264            *bool    `json:"supports_10bit_h264,omitempty"`
		Supports10BitHEVC            *bool    `json:"supports_10bit_hevc,omitempty"`
		SupportsHDR                  *bool    `json:"supports_hdr,omitempty"`
		SupportsDoVi                 *bool    `json:"supports_dovi,omitempty"`
		MaxAudioChannels             int      `json:"max_audio_channels,omitempty"`
		MaxBitrate                   int64    `json:"max_bitrate,omitempty"`
		MaxWidth                     int      `json:"max_width,omitempty"`
		MaxHeight                    int      `json:"max_height,omitempty"`
		AudioStreamIndex             *int     `json:"audio_stream_index,omitempty"`
		SupportsClientAudioSelection bool     `json:"supports_client_audio_selection,omitempty"`
		BurnSubtitleStreamIdx        *int     `json:"burn_subtitle_stream_index,omitempty"`
		StartPositionMS              *int64   `json:"start_position_ms,omitempty"`
		ForceTranscode               bool     `json:"force_transcode,omitempty"`
		ClientName                   string   `json:"client_name,omitempty"`
		// QualityReason marks max_bitrate as chosen automatically: "auto" (start quality from a
		// throughput probe) or "auto_step_down" (lowered after rebuffering). Omit for a manual choice.
		QualityReason string `json:"quality_reason,omitempty" enum:"auto,auto_step_down"`
	}
}

type PlaybackPlanResponse struct {
	Body stream.PlaybackPlan
}

type ProgressDTO struct {
	ItemID         string    `json:"item_id"`
	PositionMS     int64     `json:"position_ms"`
	DurationMS     int64     `json:"duration_ms"`
	Completed      bool      `json:"completed"`
	PlayCount      int       `json:"play_count"`
	LastPlayedAt   time.Time `json:"last_played_at,omitempty"`
	SessionStopped bool      `json:"session_stopped,omitempty"`
}

type UpdateProgressInput struct {
	ID   string `path:"id"`
	Body struct {
		PositionMS int64  `json:"position_ms" minimum:"0"`
		Completed  *bool  `json:"completed,omitempty"`
		SessionID  string `json:"session_id,omitempty"`
		// Paused is the player's state at this report; omitted means playing. Players send a report
		// immediately on pause, resume and seek so the admin Now Playing view tracks them live.
		Paused *bool `json:"paused,omitempty"`
	}
}

type ProgressResponse struct {
	Body ProgressDTO
}

type ContinueWatchingItemDTO struct {
	Item     MediaItemSummaryDTO `json:"item"`
	Progress ProgressDTO         `json:"progress"`
}

type ContinueWatchingInput struct {
	Limit int `query:"limit" default:"20" minimum:"1" maximum:"50"`
}

type ContinueWatchingResponse struct {
	Body struct {
		Items []ContinueWatchingItemDTO `json:"items"`
	}
}

type NextUpItemDTO struct {
	Item         MediaItemSummaryDTO `json:"item"`
	LastPlayedAt time.Time           `json:"last_played_at"`
	// ActivityAt is when the series was last active for the user: the later of the last play and,
	// when the next episode arrived after it, that episode's added time. Next Up is sorted by it.
	ActivityAt time.Time `json:"activity_at"`
	// NewEpisode is true when the next episode was added after the user last watched the series.
	NewEpisode bool `json:"new_episode,omitempty"`
}

type NextUpInput struct {
	Limit int `query:"limit" default:"20" minimum:"1" maximum:"50"`
}

type NextUpResponse struct {
	Body struct {
		Items []NextUpItemDTO `json:"items"`
	}
}

type ActiveStreamsResponse struct {
	Body struct {
		Streams []stream.ActiveStream `json:"streams"`
		// TranscodingEnabled mirrors the server-wide Transcoding setting (and FFmpeg availability),
		// so Now Playing can say why every session plays the original.
		TranscodingEnabled bool `json:"transcoding_enabled"`
	}
}

type StopPlaybackSessionInput struct {
	ID string `path:"id"`
}

type DirectLinkResponse struct {
	Body stream.DirectLink
}

type StreamingConfigResponse struct {
	Body stream.StreamingConfig
}

type UpdateStreamingConfigInput struct {
	Body struct {
		MaxGlobalTranscodes int `json:"max_global_transcodes,omitempty"`
		MaxUserTranscodes   int `json:"max_user_transcodes,omitempty"`
		IdleTimeoutMinutes  int `json:"idle_timeout_minutes,omitempty"`
		// IntroDBEnabled toggles community skip-segment lookups (TheIntroDB and IntroDB); omitted
		// keeps the current value.
		IntroDBEnabled *bool `json:"introdb_enabled,omitempty" required:"false"`
		// AllowHEVCEncode toggles hardware HEVC and 10-bit HDR transcoding; omitted keeps the current value.
		AllowHEVCEncode *bool `json:"allow_hevc_encode,omitempty" required:"false"`
		// AllowAV1Encode toggles hardware AV1 transcoding; omitted keeps the current value.
		AllowAV1Encode *bool `json:"allow_av1_encode,omitempty" required:"false"`
		// TranscodingEnabled turns video re-encoding on or off server-wide; omitted keeps the current value.
		TranscodingEnabled *bool `json:"transcoding_enabled,omitempty" required:"false"`
		// RemoteBudgetMbps is the total upload budget for remote playback (0 = off); omitted keeps the current value.
		RemoteBudgetMbps *int `json:"remote_budget_mbps,omitempty" required:"false" minimum:"0" maximum:"100000"`
	}
}

// probeBytes is the size of the remote throughput probe. Clients stop timing after about 1.5s,
// so 4 MiB covers about 22 Mbps fully and faster links from a full read that slow start barely
// skews; slower links are measured from a partial read.
const probeBytes = 4 << 20

func registerPlaybackRoutes(r chi.Router, api huma.API, st *store.Store, streamSvc *stream.Service, hub *events.Hub, airlockSecret []byte) {
	huma.Register(api, huma.Operation{
		OperationID: "negotiate-playback",
		Method:      http.MethodPost,
		Path:        "/api/v1/items/{id}/playback",
		Summary:     "Negotiate playback mode and issue a short-lived signed stream URL",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *PlaybackRequestInput) (*PlaybackPlanResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		plan, err := streamSvc.Negotiate(stream.WithAuthSession(ctx, sess.ID), user, in.ID, stream.ClientCapabilities{
			Containers:                   in.Body.Containers,
			VideoCodecs:                  in.Body.VideoCodecs,
			AudioCodecs:                  in.Body.AudioCodecs,
			Supports10BitH264:            in.Body.Supports10BitH264,
			Supports10BitHEVC:            in.Body.Supports10BitHEVC,
			SupportsHDR:                  in.Body.SupportsHDR,
			SupportsDoVi:                 in.Body.SupportsDoVi,
			MaxAudioChannels:             in.Body.MaxAudioChannels,
			MaxBitrate:                   in.Body.MaxBitrate,
			MaxWidth:                     in.Body.MaxWidth,
			MaxHeight:                    in.Body.MaxHeight,
			AudioStreamIndex:             in.Body.AudioStreamIndex,
			SupportsClientAudioSelection: in.Body.SupportsClientAudioSelection,
			BurnSubtitleStreamIdx:        in.Body.BurnSubtitleStreamIdx,
			StartPositionMS:              in.Body.StartPositionMS,
			ForceTranscode:               in.Body.ForceTranscode,
			ClientName:                   in.Body.ClientName,
			QualityReason:                in.Body.QualityReason,
		}, clientIPFromContext(ctx))
		if err != nil {
			return nil, mapStreamError(err)
		}
		if devID := airlockDeviceFromContext(ctx); devID != "" && len(airlockSecret) >= 16 {
			exp := plan.ExpiresAt
			if exp.IsZero() {
				exp = time.Now().UTC().Add(6 * time.Hour)
			}
			plan.StreamURL = airlock.WrapStreamURL(airlockSecret, devID, plan.StreamURL, exp)
			for i := range plan.Subtitles {
				plan.Subtitles[i].URL = airlock.WrapStreamURL(airlockSecret, devID, plan.Subtitles[i].URL, exp)
			}
		}
		return &PlaybackPlanResponse{Body: plan}, nil
	})

	// Throughput probe for automatic start quality. It always answers X-Lune-Network (lan or
	// remote, by stream.IsRemoteForQuality) and, for remote clients only, streams probeBytes of
	// incompressible data the client times. LAN clients get an empty body. Binary, so plain chi.
	r.Get("/api/v1/playback/probe", func(w http.ResponseWriter, req *http.Request) {
		if _, _, ok := currentPrincipal(req.Context()); !ok {
			http.Error(w, "authentication required", http.StatusUnauthorized)
			return
		}
		h := w.Header()
		h.Set("Cache-Control", "no-store, no-transform")
		h.Set("Content-Type", "application/octet-stream")
		if !stream.IsRemoteForQuality(clientIPFromContext(req.Context())) {
			h.Set("X-Lune-Network", "lan")
			h.Set("Content-Length", "0")
			w.WriteHeader(http.StatusOK)
			return
		}
		h.Set("X-Lune-Network", "remote")
		h.Set("Content-Length", strconv.Itoa(probeBytes))
		w.WriteHeader(http.StatusOK)
		buf := make([]byte, 64<<10)
		for sent := 0; sent < probeBytes; sent += len(buf) {
			// Fresh bytes per chunk: a proxy compressing with a large window (zstd, brotli) could
			// shrink a repeated chunk and inflate the measured throughput.
			_, _ = rand.Read(buf)
			if _, err := w.Write(buf[:min(len(buf), probeBytes-sent)]); err != nil {
				return
			}
		}
	})

	huma.Register(api, huma.Operation{
		OperationID: "create-direct-link",
		Method:      http.MethodPost,
		Path:        "/api/v1/items/{id}/direct-link",
		Summary:     "Generate short-lived signed direct stream and download URLs for an item",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *ItemIDInput) (*DirectLinkResponse, error) {
		user, sess, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		link, err := streamSvc.CreateDirectLink(stream.WithAuthSession(ctx, sess.ID), user, in.ID)
		if err != nil {
			return nil, mapStreamError(err)
		}
		if devID := airlockDeviceFromContext(ctx); devID != "" && len(airlockSecret) >= 16 {
			exp := link.ExpiresAt
			if exp.IsZero() {
				exp = time.Now().UTC().Add(6 * time.Hour)
			}
			link.StreamURL = airlock.WrapStreamURL(airlockSecret, devID, link.StreamURL, exp)
			link.DownloadURL = airlock.WrapStreamURL(airlockSecret, devID, link.DownloadURL, exp)
		}
		return &DirectLinkResponse{Body: link}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-playback-progress",
		Method:      http.MethodPut,
		Path:        "/api/v1/items/{id}/progress",
		Summary:     "Update watch progress and resume position for the current user",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *UpdateProgressInput) (*ProgressResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		prog, err := streamSvc.UpdateProgress(ctx, user, in.ID, in.Body.PositionMS, in.Body.Completed, in.Body.SessionID, in.Body.Paused)
		if err != nil {
			return nil, mapStreamError(err)
		}
		if prog.Completed || in.Body.Completed != nil {
			hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
		}
		return &ProgressResponse{
			Body: ProgressDTO{
				ItemID:         prog.ItemID,
				PositionMS:     prog.PositionMS,
				DurationMS:     prog.DurationMS,
				Completed:      prog.Completed,
				PlayCount:      prog.PlayCount,
				LastPlayedAt:   prog.LastPlayedAt,
				SessionStopped: streamSvc.IsSessionRevoked(in.Body.SessionID),
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-playback-progress",
		Method:      http.MethodGet,
		Path:        "/api/v1/items/{id}/progress",
		Summary:     "Get watch progress for the current user",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *ItemIDInput) (*ProgressResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		prog, err := streamSvc.GetProgress(ctx, user, in.ID)
		if err != nil {
			return nil, mapStreamError(err)
		}
		return &ProgressResponse{
			Body: ProgressDTO{
				ItemID:       prog.ItemID,
				PositionMS:   prog.PositionMS,
				DurationMS:   prog.DurationMS,
				Completed:    prog.Completed,
				PlayCount:    prog.PlayCount,
				LastPlayedAt: prog.LastPlayedAt,
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "clear-playback-progress",
		Method:        http.MethodDelete,
		Path:          "/api/v1/items/{id}/progress",
		Summary:       "Clear watch progress and remove an item from Continue Watching for the current user",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Playback"},
	}, func(ctx context.Context, in *ItemIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := streamSvc.ClearProgress(ctx, user, in.ID); err != nil {
			return nil, mapStreamError(err)
		}
		hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-continue-watching",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/continue",
		Summary:     "List in-progress items for the Continue Watching shelf",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *ContinueWatchingInput) (*ContinueWatchingResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		entries, err := streamSvc.ContinueWatching(ctx, user, in.Limit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load continue watching", err)
		}
		out := &ContinueWatchingResponse{}
		out.Body.Items = make([]ContinueWatchingItemDTO, 0, len(entries))
		keys := make([]string, 0, len(entries))
		for _, e := range entries {
			keys = append(keys, itemExternalRatingKey(e.Item))
		}
		extRatings := loadExternalRatingsForKeys(ctx, st, keys)
		for _, e := range entries {
			itemDTO := toMediaSummaryDTO(e.Item)
			if extRatings != nil {
				itemDTO.ExternalRatings = extRatings[itemExternalRatingKey(e.Item)]
			}
			out.Body.Items = append(out.Body.Items, ContinueWatchingItemDTO{
				Item: itemDTO,
				Progress: ProgressDTO{
					ItemID:       e.Progress.ItemID,
					PositionMS:   e.Progress.PositionMS,
					DurationMS:   e.Progress.DurationMS,
					Completed:    e.Progress.Completed,
					PlayCount:    e.Progress.PlayCount,
					LastPlayedAt: e.Progress.LastPlayedAt,
				},
			})
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "list-next-up",
		Method:      http.MethodGet,
		Path:        "/api/v1/playback/next-up",
		Summary:     "List the next unwatched episode for each recently watched series",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *NextUpInput) (*NextUpResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		entries, err := streamSvc.NextUp(ctx, user, in.Limit)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load next up", err)
		}
		out := &NextUpResponse{}
		out.Body.Items = make([]NextUpItemDTO, 0, len(entries))
		keys := make([]string, 0, len(entries))
		for _, e := range entries {
			keys = append(keys, itemExternalRatingKey(e.Item))
		}
		extRatings := loadExternalRatingsForKeys(ctx, st, keys)
		for _, e := range entries {
			itemDTO := toMediaSummaryDTO(e.Item)
			if extRatings != nil {
				itemDTO.ExternalRatings = extRatings[itemExternalRatingKey(e.Item)]
			}
			out.Body.Items = append(out.Body.Items, NextUpItemDTO{
				Item:         itemDTO,
				LastPlayedAt: e.LastPlayedAt,
				ActivityAt:   e.ActivityAt,
				NewEpisode:   e.NewEpisode,
			})
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "hide-next-up",
		Method:        http.MethodDelete,
		Path:          "/api/v1/playback/next-up/{id}",
		Summary:       "Hide an episode's series from Next Up until the user plays one of its episodes again",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Playback"},
	}, func(ctx context.Context, in *ItemIDInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := streamSvc.HideFromNextUp(ctx, user, in.ID); err != nil {
			return nil, mapStreamError(err)
		}
		hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "stop-playback-session",
		Method:        http.MethodDelete,
		Path:          "/api/v1/playback/sessions/{id}",
		Summary:       "Stop an active playback or transcode session",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Playback"},
	}, func(ctx context.Context, in *StopPlaybackSessionInput) (*struct{}, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if err := streamSvc.StopSessionForUser(in.ID, user); err != nil {
			return nil, mapStreamError(err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-streams",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/streams",
		Summary:     "List currently active media streams (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*ActiveStreamsResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		out := &ActiveStreamsResponse{}
		out.Body.Streams = streamSvc.ListActiveStreams()
		out.Body.TranscodingEnabled = streamSvc.VideoTranscodeAllowed()
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-streaming-config",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/streaming/config",
		Summary:     "Get live transcoding concurrency and idle timeout settings (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*StreamingConfigResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		return &StreamingConfigResponse{Body: streamSvc.GetStreamingConfig()}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-streaming-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/streaming/config",
		Summary:     "Update live transcoding concurrency, idle timeout and community skip-timestamp lookup settings (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateStreamingConfigInput) (*StreamingConfigResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		curCfg := streamSvc.GetStreamingConfig()
		introDB := curCfg.IntroDBEnabled
		if in.Body.IntroDBEnabled != nil {
			introDB = *in.Body.IntroDBEnabled
		}
		allowHEVC := curCfg.AllowHEVCEncode
		if in.Body.AllowHEVCEncode != nil {
			allowHEVC = *in.Body.AllowHEVCEncode
		}
		allowAV1 := curCfg.AllowAV1Encode
		if in.Body.AllowAV1Encode != nil {
			allowAV1 = *in.Body.AllowAV1Encode
		}
		transcoding := curCfg.TranscodingEnabled
		if in.Body.TranscodingEnabled != nil {
			transcoding = *in.Body.TranscodingEnabled
		}
		remoteBudget := curCfg.RemoteBudgetMbps
		if in.Body.RemoteBudgetMbps != nil {
			remoteBudget = *in.Body.RemoteBudgetMbps
		}
		updated, err := streamSvc.UpdateStreamingConfig(ctx, user, stream.StreamingConfig{
			MaxGlobalTranscodes: in.Body.MaxGlobalTranscodes,
			MaxUserTranscodes:   in.Body.MaxUserTranscodes,
			IdleTimeoutMinutes:  in.Body.IdleTimeoutMinutes,
			IntroDBEnabled:      introDB,
			AllowHEVCEncode:     allowHEVC,
			AllowAV1Encode:      allowAV1,
			TranscodingEnabled:  transcoding,
			RemoteBudgetMbps:    remoteBudget,
		}, clientIPFromContext(ctx))
		if err != nil {
			if errors.Is(err, stream.ErrInvalidStreamingConfig) {
				return nil, huma.Error422UnprocessableEntity(err.Error())
			}
			return nil, huma.Error500InternalServerError("failed to update streaming configuration", err)
		}
		return &StreamingConfigResponse{Body: updated}, nil
	})

	// Signed binary media streaming routes (no cookie/header required; HMAC token authorizes stream).
	r.Get("/stream/direct/{token}", func(w http.ResponseWriter, req *http.Request) {
		streamSvc.ServeDirect(w, req, chi.URLParam(req, "token"))
	})
	r.Get("/stream/hls/{token}/{file}", func(w http.ResponseWriter, req *http.Request) {
		streamSvc.ServeHLS(w, req, chi.URLParam(req, "token"), chi.URLParam(req, "file"))
	})
	r.Get("/stream/sub/{token}/{file}", func(w http.ResponseWriter, req *http.Request) {
		streamSvc.ServeSubtitle(w, req, chi.URLParam(req, "token"), chi.URLParam(req, "file"))
	})
}

func mapStreamError(err error) error {
	switch {
	case errors.Is(err, stream.ErrItemNotFound):
		return huma.Error404NotFound("media item not found")
	case errors.Is(err, stream.ErrFileMissing):
		return huma.Error404NotFound("media file is unavailable on disk")
	case errors.Is(err, stream.ErrForbidden):
		return huma.Error403Forbidden("access to this media resource is restricted")
	case errors.Is(err, stream.ErrTooManyTranscodes):
		return huma.Error429TooManyRequests("too many concurrent transcode sessions")
	case errors.Is(err, stream.ErrVideoTranscodeOff):
		return huma.Error422UnprocessableEntity(stream.VideoTranscodeOffMessage)
	default:
		return huma.Error500InternalServerError("playback error")
	}
}
