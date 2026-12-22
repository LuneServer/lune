package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/store"
)

type SeriesSummaryDTO struct {
	LibraryID       string              `json:"library_id"`
	LibraryKind     string              `json:"library_kind,omitempty"`
	Title           string              `json:"title"`
	OriginalTitle   string              `json:"original_title,omitempty"`
	Year            *int                `json:"year,omitempty"`
	Rating          float64             `json:"rating,omitempty"`
	RatingVotes     *int                `json:"rating_votes,omitempty"` // TMDB vote count behind rating
	ExternalRatings *ExternalRatingsDTO `json:"external_ratings,omitempty"`
	ContentRating   string              `json:"content_rating,omitempty"`
	Genres          []string            `json:"genres,omitempty"`
	Overview        string              `json:"overview,omitempty"`
	VideoWidth      int                 `json:"video_width,omitempty"`
	VideoHeight     int                 `json:"video_height,omitempty"`
	VideoHDR        string              `json:"video_hdr,omitempty"`
	SeasonCount     int                 `json:"season_count"`
	EpisodeCount    int                 `json:"episode_count"`
	DualAudio       bool                `json:"dual_audio,omitempty"`
	PosterURL       string              `json:"poster_url,omitempty"`
	BackdropURL     string              `json:"backdrop_url,omitempty"`
	LatestAddedAt   time.Time           `json:"latest_added_at"`
	SearchScore     float64             `json:"search_score,omitempty" doc:"Relevance of a search match when q is given: higher is better, comparable across /items and /series results for the same q"`
}

type SeriesEpisodeDTO struct {
	Item     MediaItemSummaryDTO `json:"item"`
	Progress *ProgressDTO        `json:"progress,omitempty"`
}

type SeriesSeasonDTO struct {
	SeasonNumber int                `json:"season_number"`
	Episodes     []SeriesEpisodeDTO `json:"episodes"`
}

type ListSeriesInput struct {
	LibraryID     string  `query:"library_id"`
	Query         string  `query:"q"`
	Genre         string  `query:"genre"`
	Person        string  `query:"person"`
	Studio        string  `query:"studio"`
	ContentRating string  `query:"content_rating"`
	MinRating     float64 `query:"min_rating" minimum:"0" maximum:"10"`
	Year          int     `query:"year" minimum:"0" maximum:"2200"`
	Decade        int     `query:"decade" minimum:"0" maximum:"2200"`
	Resolution    string  `query:"resolution" enum:",4k,1080p,720p"`
	HDR           bool    `query:"hdr"`
	DualAudio     bool    `query:"dual_audio"`
	Watched       string  `query:"watched" enum:",watched,unwatched"`
	Favorite      bool    `query:"favorite" doc:"Only series with an episode among the user's favourites"`
	Letters       bool    `query:"letters" doc:"Also return letters, the list's first-letter index. Only for lists sorted by title"`
	Sort          string  `query:"sort" enum:",relevance,title,recent,year,rating" doc:"relevance (the default with q) ranks search matches best first; without q the default is title"`
}

type ListSeriesResponse struct {
	Body struct {
		Series  []SeriesSummaryDTO `json:"series"`
		Letters []TitleLetterDTO   `json:"letters,omitempty" doc:"With letters=true and a title sort: where each first letter starts in the list, in list order"`
	}
}

type SeriesDetailInput struct {
	LibraryID string `query:"library_id"`
	Title     string `query:"title" required:"true"`
}

type SeriesDetailResponse struct {
	Body struct {
		LibraryID            string               `json:"library_id"`
		LibraryKind          string               `json:"library_kind,omitempty"`
		RepresentativeItemID string               `json:"representative_item_id,omitempty"`
		Title                string               `json:"title"`
		OriginalTitle        string               `json:"original_title,omitempty"`
		Overview             string               `json:"overview,omitempty"`
		Tagline              string               `json:"tagline,omitempty"`
		Year                 *int                 `json:"year,omitempty"`
		Rating               float64              `json:"rating,omitempty"`
		RatingVotes          *int                 `json:"rating_votes,omitempty"`
		ExternalRatings      *ExternalRatingsDTO  `json:"external_ratings,omitempty"`
		ContentRating        string               `json:"content_rating,omitempty"`
		Genres               []string             `json:"genres"`
		Studios              []string             `json:"studios"`
		Cast                 []CreditPersonDTO    `json:"cast"`
		TMDBID               string               `json:"tmdb_id,omitempty"`
		IMDBID               string               `json:"imdb_id,omitempty"`
		DualAudio            bool                 `json:"dual_audio,omitempty"`
		PosterURL            string               `json:"poster_url,omitempty"`
		BackdropURL          string               `json:"backdrop_url,omitempty"`
		SeasonCount          int                  `json:"season_count"`
		EpisodeCount         int                  `json:"episode_count"`
		WatchedCount         int                  `json:"watched_count"`
		InWatchlist          bool                 `json:"in_watchlist"`
		IsFavorite           bool                 `json:"is_favorite"`
		NextUp               *MediaItemSummaryDTO `json:"next_up,omitempty"`
		Seasons              []SeriesSeasonDTO    `json:"seasons"`
		LockedFields         []string             `json:"locked_fields" doc:"Series fields an admin edited and locked; their values replace the episode-derived ones"`
	}
}

type UpdateSeriesMetadataInput struct {
	Body struct {
		LibraryID     string         `json:"library_id" minLength:"1"`
		Title         string         `json:"title" minLength:"1" doc:"The series' current title"`
		NewTitle      *string        `json:"new_title,omitempty" maxLength:"300" doc:"Rename the series (locks the title)"`
		OriginalTitle *string        `json:"original_title,omitempty" maxLength:"300"`
		Year          *int           `json:"year,omitempty" minimum:"0" maximum:"2200" doc:"0 clears the year"`
		Overview      *string        `json:"overview,omitempty" maxLength:"10000"`
		Tagline       *string        `json:"tagline,omitempty" maxLength:"500"`
		Rating        *float64       `json:"rating,omitempty" minimum:"0" maximum:"10"`
		ContentRating *string        `json:"content_rating,omitempty" maxLength:"32"`
		Genres        *[]string      `json:"genres,omitempty" maxItems:"50"`
		Studios       *[]string      `json:"studios,omitempty" maxItems:"50"`
		Cast          *[]CastEditDTO `json:"cast,omitempty" maxItems:"100" doc:"Replaces the series cast in order; members keep their TMDB headshot when the name is unchanged"`
		LockedFields  *[]string      `json:"locked_fields,omitempty" maxItems:"20" doc:"When given, replaces the series' lock list exactly ([] unlocks everything); when omitted, every field in this request is added to the existing locks"`
	}
}

type UpdateSeriesMetadataResponse struct {
	Body struct {
		LibraryID    string   `json:"library_id"`
		Title        string   `json:"title" doc:"The series' title after the edit; use it for series detail"`
		LockedFields []string `json:"locked_fields"`
	}
}

type SeriesWatchedInput struct {
	Body struct {
		LibraryID    string `json:"library_id" minLength:"1"`
		Title        string `json:"title" minLength:"1"`
		SeasonNumber *int   `json:"season_number,omitempty"`
		Completed    bool   `json:"completed"`
	}
}

type SeriesRefreshInput struct {
	Body struct {
		LibraryID     string `json:"library_id" minLength:"1"`
		Title         string `json:"title" minLength:"1"`
		OverrideTitle string `json:"override_title,omitempty" maxLength:"200"`
		OverrideYear  *int   `json:"override_year,omitempty" minimum:"1880" maximum:"2200"`
		TMDBID        string `json:"tmdb_id,omitempty" maxLength:"32"`
	}
}

type SeriesBulkResponse struct {
	Body struct {
		Updated int    `json:"updated"`
		Title   string `json:"title,omitempty"`
	}
}

type NextEpisodeResponse struct {
	Body struct {
		NextItem *MediaItemSummaryDTO `json:"next_item,omitempty"`
	}
}

func toSeriesSummaryDTO(ss store.SeriesSummary) SeriesSummaryDTO {
	dto := SeriesSummaryDTO{
		LibraryID:     ss.LibraryID,
		SearchScore:   ss.SearchScore,
		LibraryKind:   ss.LibraryKind,
		Title:         ss.Title,
		OriginalTitle: ss.OriginalTitle,
		Year:          ss.Year,
		Rating:        ss.Rating,
		RatingVotes:   ss.RatingVotes,
		ContentRating: ss.ContentRating,
		Genres:        decodeStringList(ss.GenresJSON),
		Overview:      ss.Overview,
		VideoWidth:    ss.VideoWidth,
		VideoHeight:   ss.VideoHeight,
		VideoHDR:      ss.VideoHDR,
		SeasonCount:   ss.SeasonCount,
		EpisodeCount:  ss.EpisodeCount,
		DualAudio:     ss.DualAudio,
		LatestAddedAt: ss.LatestAddedAt,
	}
	if ss.HasPoster && ss.RepresentativeItemID != "" {
		dto.PosterURL = "/api/v1/items/" + ss.RepresentativeItemID + "/artwork/poster"
	}
	if ss.HasBackdrop && ss.RepresentativeItemID != "" {
		dto.BackdropURL = "/api/v1/items/" + ss.RepresentativeItemID + "/artwork/backdrop"
	}
	// Locked series artwork replaces the representative episode's.
	if ss.PosterOverrideID != "" {
		dto.PosterURL = "/api/v1/series/artwork/" + ss.PosterOverrideID + "/poster?v=" + strconv.FormatInt(ss.ArtVersion, 36)
	}
	if ss.BackdropOverrideID != "" {
		dto.BackdropURL = "/api/v1/series/artwork/" + ss.BackdropOverrideID + "/backdrop?v=" + strconv.FormatInt(ss.ArtVersion, 36)
	}
	return dto
}

// applySeriesOverrideToDetail replaces episode-derived series fields with locked ones.
func applySeriesOverrideToDetail(out *SeriesDetailResponse, o store.SeriesOverride) {
	b := &out.Body
	b.LockedFields = lockedFieldsOrEmpty(o.LockedFields)
	if o.Locked(library.FieldOriginalTitle) {
		b.OriginalTitle = o.OriginalTitle
	}
	if o.Locked(library.FieldYear) {
		b.Year = o.Year
	}
	if o.Locked(library.FieldOverview) {
		b.Overview = o.Overview
	}
	if o.Locked(library.FieldTagline) {
		b.Tagline = o.Tagline
	}
	if o.Locked(library.FieldRating) {
		b.Rating = o.Rating
		b.RatingVotes = nil
	}
	if o.Locked(library.FieldContentRating) {
		b.ContentRating = o.ContentRating
	}
	if o.Locked(library.FieldGenres) {
		b.Genres = decodeStringList(o.GenresJSON)
	}
	if o.Locked(library.FieldStudios) {
		b.Studios = decodeStringList(o.StudiosJSON)
	}
	if o.Locked(library.FieldCast) {
		b.Cast = decodeCreditPeople(o.CastJSON)
	}
	if o.Locked(library.FieldPoster) && o.PosterPath != "" {
		b.PosterURL = seriesArtworkURL(o.ID, "poster", o.PosterPath)
	}
	if o.Locked(library.FieldBackdrop) && o.BackdropPath != "" {
		b.BackdropURL = seriesArtworkURL(o.ID, "backdrop", o.BackdropPath)
	}
}

func registerSeriesRoutes(api huma.API, st *store.Store, libSvc *library.Service, authSvc *auth.Service, ratingsSvc *ratings.Service, hub *events.Hub) {
	huma.Register(api, huma.Operation{
		OperationID: "list-series",
		Method:      http.MethodGet,
		Path:        "/api/v1/series",
		Summary:     "List TV series grouped from indexed episodes",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *ListSeriesInput) (*ListSeriesResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		if !unrestricted && in.LibraryID != "" && !containsString(allowedIDs, in.LibraryID) {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		list, err := libSvc.ListSeriesFiltered(ctx, store.SeriesListFilter{
			LibraryID:         in.LibraryID,
			AllowedLibraryIDs: allowedIDs,
			RestrictLibraries: !unrestricted,
			MaxContentRating:  user.EffectiveMaxContentRating(),
			UserID:            user.ID,
			Query:             in.Query,
			Genre:             in.Genre,
			Person:            in.Person,
			Studio:            in.Studio,
			ContentRating:     in.ContentRating,
			MinRating:         in.MinRating,
			RatingSource:      userRatingSource(ctx, ratingsSvc, user),
			Year:              in.Year,
			Decade:            in.Decade,
			Resolution:        in.Resolution,
			HDR:               in.HDR,
			DualAudio:         in.DualAudio,
			Watched:           in.Watched,
			Favorite:          in.Favorite,
			Sort:              in.Sort,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list series", err)
		}
		out := &ListSeriesResponse{}
		out.Body.Series = make([]SeriesSummaryDTO, 0, len(list))
		ratingKeys := make([]string, 0, len(list))
		for _, ss := range list {
			ratingKeys = append(ratingKeys, seriesExternalRatingKey(ss))
		}
		extRatings := loadExternalRatingsForKeys(ctx, st, ratingKeys)
		for _, ss := range list {
			dto := toSeriesSummaryDTO(ss)
			if extRatings != nil {
				dto.ExternalRatings = extRatings[seriesExternalRatingKey(ss)]
			}
			out.Body.Series = append(out.Body.Series, dto)
		}
		if in.Letters && store.SortsByTitle(in.Sort, in.Query) {
			titles := make([]string, 0, len(list))
			for _, ss := range list {
				titles = append(titles, ss.Title)
			}
			out.Body.Letters = toTitleLetterDTOs(store.TitleLetters(titles))
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-series-detail",
		Method:      http.MethodGet,
		Path:        "/api/v1/series/detail",
		Summary:     "Get seasons, episodes, watch progress, and Next Up for a TV series",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SeriesDetailInput) (*SeriesDetailResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		allowedIDs, unrestricted, err := authSvc.LibraryScope(ctx, user)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to resolve library permissions", err)
		}
		if !unrestricted && in.LibraryID != "" && !containsString(allowedIDs, in.LibraryID) {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		eps, err := libSvc.ListSeriesEpisodes(ctx, in.LibraryID, in.Title, user.ID, allowedIDs, !unrestricted, user.EffectiveMaxContentRating())
		if err != nil {
			return nil, mapLibraryError(err)
		}

		out := &SeriesDetailResponse{}
		out.Body.Genres = []string{}
		out.Body.Studios = []string{}
		out.Body.Cast = []CreditPersonDTO{}
		out.Body.LibraryID = eps[0].Item.LibraryID
		out.Body.RepresentativeItemID = eps[0].Item.ID
		if lib, libErr := libSvc.GetLibrary(ctx, eps[0].Item.LibraryID); libErr == nil {
			out.Body.LibraryKind = lib.Kind
		}
		out.Body.Title = eps[0].Item.SeriesTitle
		out.Body.EpisodeCount = len(eps)

		if inWL, isFav, markErr := authSvc.GetItemMarks(ctx, user.ID, eps[0].Item.ID); markErr == nil {
			out.Body.InWatchlist = inWL
			out.Body.IsFavorite = isFav
		}

		seasonIdx := make(map[int]int)
		nextUpIdx := store.SelectSeriesNextUpIndex(eps)
		var nextUp *MediaItemSummaryDTO
		watchedCount := 0

		episodeKeys := make([]string, 0, len(eps))
		for _, ep := range eps {
			episodeKeys = append(episodeKeys, itemExternalRatingKey(ep.Item))
		}
		episodeRatings := loadExternalRatingsForKeys(ctx, st, episodeKeys)

		var regularOverview, fallbackOverview string
		for i, ep := range eps {
			summary := toMediaSummaryDTO(ep.Item)
			summary.ExternalRatings = episodeRatings[itemExternalRatingKey(ep.Item)]
			isRegularSeason := ep.Item.SeasonNumber == nil || *ep.Item.SeasonNumber > 0
			if out.Body.OriginalTitle == "" && ep.Item.OriginalTitle != "" {
				out.Body.OriginalTitle = ep.Item.OriginalTitle
			}
			if out.Body.Tagline == "" && ep.Item.Tagline != "" {
				out.Body.Tagline = ep.Item.Tagline
			}
			if ep.Item.Overview != "" {
				if isRegularSeason && regularOverview == "" {
					regularOverview = ep.Item.Overview
				}
				if fallbackOverview == "" {
					fallbackOverview = ep.Item.Overview
				}
			}
			if ep.Item.Rating > out.Body.Rating {
				out.Body.Rating = ep.Item.Rating
				out.Body.RatingVotes = ep.Item.RatingVotes
			}
			if out.Body.ContentRating == "" && ep.Item.ContentRating != "" {
				out.Body.ContentRating = ep.Item.ContentRating
			}
			if len(out.Body.Genres) == 0 {
				if g := decodeStringList(ep.Item.GenresJSON); len(g) > 0 {
					out.Body.Genres = g
				}
			}
			if len(out.Body.Studios) == 0 {
				if st := decodeStringList(ep.Item.StudiosJSON); len(st) > 0 {
					out.Body.Studios = st
				}
			}
			if len(out.Body.Cast) == 0 {
				if c := decodeCreditPeople(ep.Item.CastJSON); len(c) > 0 {
					out.Body.Cast = c
				}
			}
			if out.Body.TMDBID == "" && ep.Item.TMDBID != "" {
				out.Body.TMDBID = ep.Item.TMDBID
			}
			if out.Body.IMDBID == "" && ep.Item.IMDBID != "" {
				out.Body.IMDBID = ep.Item.IMDBID
			}
			if summary.DualAudio {
				out.Body.DualAudio = true
			}
			if out.Body.Year == nil && ep.Item.Year != nil {
				out.Body.Year = ep.Item.Year
			}
			if out.Body.PosterURL == "" && summary.PosterURL != "" {
				out.Body.PosterURL = summary.PosterURL
			}
			if out.Body.BackdropURL == "" && summary.BackdropURL != "" {
				out.Body.BackdropURL = summary.BackdropURL
			}

			var progDTO *ProgressDTO
			completed := false
			if ep.Progress != nil {
				completed = ep.Progress.Completed
				if completed {
					watchedCount++
				}
				progDTO = &ProgressDTO{
					ItemID:       ep.Progress.ItemID,
					PositionMS:   ep.Progress.PositionMS,
					DurationMS:   ep.Progress.DurationMS,
					Completed:    ep.Progress.Completed,
					PlayCount:    ep.Progress.PlayCount,
					LastPlayedAt: ep.Progress.LastPlayedAt,
				}
			}

			if i == nextUpIdx {
				cp := summary
				nextUp = &cp
			}

			sNum := 0
			if ep.Item.SeasonNumber != nil {
				sNum = *ep.Item.SeasonNumber
			}
			idx, exists := seasonIdx[sNum]
			if !exists {
				idx = len(out.Body.Seasons)
				seasonIdx[sNum] = idx
				out.Body.Seasons = append(out.Body.Seasons, SeriesSeasonDTO{SeasonNumber: sNum})
			}
			out.Body.Seasons[idx].Episodes = append(out.Body.Seasons[idx].Episodes, SeriesEpisodeDTO{
				Item:     summary,
				Progress: progDTO,
			})
		}

		if regularOverview != "" {
			out.Body.Overview = regularOverview
		} else {
			out.Body.Overview = fallbackOverview
		}

		if st != nil {
			if rating, votes, err := st.GetShowRating(ctx, out.Body.TMDBID); err == nil && rating > 0 {
				out.Body.Rating = rating
				out.Body.RatingVotes = votes
			}
		}
		out.Body.ExternalRatings = lookupExternalRating(ctx, st, out.Body.IMDBID, out.Body.TMDBID, "show")

		out.Body.SeasonCount = len(out.Body.Seasons)
		out.Body.WatchedCount = watchedCount
		out.Body.NextUp = nextUp
		out.Body.LockedFields = []string{}
		if o, ok, oErr := libSvc.GetSeriesOverride(ctx, out.Body.LibraryID, out.Body.Title); oErr != nil {
			return nil, huma.Error500InternalServerError("failed to load series metadata overrides", oErr)
		} else if ok {
			applySeriesOverrideToDetail(out, o)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-series-metadata",
		Method:      http.MethodPatch,
		Path:        "/api/v1/series/metadata",
		Summary:     "Edit and lock a series' metadata (admin only)",
		Description: "Series metadata normally comes from the episodes; locked fields are stored on the series and shown instead, so scans and refreshes never change them. Edited fields are locked unless `locked_fields` is sent, which replaces the lock list as is. Renaming (`new_title`) keeps the series together across scans: differently spelled releases still merge, and its old title keeps matching. A rename onto another series' title, or one that only differs from it in case, punctuation, apostrophes or a/an/the, is a 409. Unlocking `title` renames the series back. Lockable fields: " + strings.Join(library.SeriesLockableFields, ", ") + ".",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *UpdateSeriesMetadataInput) (*UpdateSeriesMetadataResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		b := in.Body
		o, title, err := libSvc.UpdateSeriesMetadata(ctx, b.LibraryID, b.Title, library.SeriesMetadataEdit{
			Title: b.NewTitle, OriginalTitle: b.OriginalTitle, Year: b.Year, Overview: b.Overview,
			Tagline: b.Tagline, Rating: b.Rating, ContentRating: b.ContentRating, Genres: b.Genres,
			Studios: b.Studios, Cast: toCastEdits(b.Cast), LockedFields: b.LockedFields,
		})
		if err != nil {
			return nil, mapLibraryError(err)
		}
		out := &UpdateSeriesMetadataResponse{}
		out.Body.LibraryID = b.LibraryID
		out.Body.Title = title
		out.Body.LockedFields = lockedFieldsOrEmpty(o.LockedFields)
		hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: b.LibraryID, Updated: 1})
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "set-series-watched",
		Method:      http.MethodPost,
		Path:        "/api/v1/series/watched",
		Summary:     "Mark an entire series or season as watched or unwatched for the current user",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *SeriesWatchedInput) (*SeriesBulkResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, in.Body.LibraryID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		n, err := libSvc.SetSeriesWatched(ctx, user.ID, in.Body.LibraryID, in.Body.Title, in.Body.SeasonNumber, in.Body.Completed)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeUserStateChanged, UserID: user.ID, Reason: events.ReasonProgress})
		out := &SeriesBulkResponse{}
		out.Body.Updated = n
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "refresh-series-metadata",
		Method:      http.MethodPost,
		Path:        "/api/v1/series/refresh",
		Summary:     "Re-probe and re-enrich all episodes in a series, with optional title/year re-match (admin only)",
		Tags:        []string{"Media"},
	}, func(ctx context.Context, in *SeriesRefreshInput) (*SeriesBulkResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		n, resolvedTitle, err := libSvc.RefreshSeries(ctx, in.Body.LibraryID, in.Body.Title, in.Body.OverrideTitle, in.Body.OverrideYear, in.Body.TMDBID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		hub.Publish(events.Event{Type: events.TypeLibraryUpdated, LibraryID: in.Body.LibraryID, Updated: n})
		out := &SeriesBulkResponse{}
		out.Body.Updated = n
		out.Body.Title = resolvedTitle
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-next-episode",
		Method:      http.MethodGet,
		Path:        "/api/v1/items/{id}/next",
		Summary:     "Get the next sequential episode for Up Next auto-advance",
		Tags:        []string{"Playback"},
	}, func(ctx context.Context, in *ItemIDInput) (*NextEpisodeResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		cur, err := libSvc.GetItem(ctx, in.ID)
		if err != nil {
			return nil, mapLibraryError(err)
		}
		allowed, err := authSvc.CanAccessLibrary(ctx, user, cur.LibraryID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to check library access", err)
		}
		if !allowed {
			return nil, huma.Error403Forbidden("access to this library is restricted")
		}
		if !canAccessItemRating(ctx, authSvc, user, cur) {
			return nil, huma.Error403Forbidden("content is restricted by parental controls")
		}
		next, err := libSvc.GetNextEpisode(ctx, in.ID)
		if err != nil {
			if errors.Is(err, library.ErrNotFound) {
				return &NextEpisodeResponse{}, nil
			}
			return nil, huma.Error500InternalServerError("failed to resolve next episode", err)
		}
		if !canAccessItemRating(ctx, authSvc, user, next) {
			return &NextEpisodeResponse{}, nil
		}
		dto := toMediaSummaryDTO(next)
		dto.ExternalRatings = loadExternalRatingsForKeys(ctx, st, []string{itemExternalRatingKey(next)})[itemExternalRatingKey(next)]
		out := &NextEpisodeResponse{}
		out.Body.NextItem = &dto
		return out, nil
	})
}
