package requests

import (
	"context"
	"errors"
	"time"

	"github.com/LuneServer/lune/internal/store"
)

// defaultSendTimeout bounds one send to Radarr or Sonarr, which can take several calls.
const defaultSendTimeout = 45 * time.Second

type titleKey struct {
	mediaType string
	tmdbID    int
}

// titleWork is a title being stored, sent or deleted. It lives in memory only: a request that was
// being sent when the server stopped keeps its stored status, and can simply be sent again.
type titleWork struct {
	sendingID string // the request being sent, if that is what is happening
	done      chan struct{}
}

// holdTitle keeps everyone else from storing, sending or deleting a request for a title until release
// is called (more than once is fine). held is false when somebody already has it. sendingID names the
// request that is about to be sent.
func (s *Service) holdTitle(mediaType string, tmdbID int, sendingID string) (release func(), held bool) {
	key := titleKey{mediaType, tmdbID}
	s.titlesMu.Lock()
	defer s.titlesMu.Unlock()
	if s.titles[key] != nil {
		return func() {}, false
	}
	work := &titleWork{sendingID: sendingID, done: make(chan struct{})}
	s.titles[key] = work
	return func() {
		s.titlesMu.Lock()
		defer s.titlesMu.Unlock()
		if s.titles[key] == work {
			delete(s.titles, key)
			close(work.done)
		}
	}, true
}

func (s *Service) sendOf(req store.MediaRequest) *titleWork {
	s.titlesMu.Lock()
	defer s.titlesMu.Unlock()
	if work := s.titles[titleKey{req.MediaType, req.TMDBID}]; work != nil && work.sendingID == req.ID {
		return work
	}
	return nil
}

func (s *Service) isSending(req store.MediaRequest) bool { return s.sendOf(req) != nil }

// waitUntilSent waits for a send of req to finish, and reports whether there was one. Sends are
// bounded by sendTimeout.
func (s *Service) waitUntilSent(req store.MediaRequest) bool {
	work := s.sendOf(req)
	if work == nil {
		return false
	}
	<-work.done
	return true
}

type sendResult struct {
	saved store.MediaRequestWithUser
	// recorded is false when the request was declined, or its title added, while it was being sent.
	// That stands, and what the send led to isn't news to anyone.
	recorded bool
	// sent is false when nothing is connected for it, so it waits to be added by hand.
	sent bool
}

// send sends req to the Radarr or Sonarr it belongs to and records the outcome, unless req no longer
// has the status it came with. The caller holds the title, and passes a ctx that outlives the page
// that asked. An error means the outcome is not recorded.
func (s *Service) send(ctx context.Context, req store.MediaRequest, reviewerID string, isAnimeOverride *bool) (sendResult, error) {
	cfg, err := loadStoredConfig(ctx, s.store, s.envCfg, s.tmdb != nil)
	if err != nil {
		return sendResult{}, err
	}
	upd := store.MediaRequestStatusUpdate{
		From:       []string{req.Status},
		Status:     store.RequestStatusApproved,
		ReviewedBy: reviewerID,
		IsAnime:    isAnimeOverride,
	}
	// Without a connection it stays approved, for the admin to add by hand.
	if slotName, slotCfg, ok := selectArrSlot(cfg, req.MediaType, req.IsAnime); ok {
		upd.ExternalService = slotName
		sendCtx, cancel := context.WithTimeout(ctx, s.sendTimeout)
		if req.MediaType == "movie" {
			upd.ExternalID, err = s.arr.AddMovie(sendCtx, slotCfg, req.TMDBID, req.Title)
		} else {
			upd.ExternalID, err = s.arr.AddSeries(sendCtx, slotCfg, req.TMDBID, req.TVDBID, req.Title)
		}
		cancel()
		if err != nil {
			s.logger.Warn("failed to dispatch media request to arr",
				"request_id", req.ID,
				"slot", slotName,
				"title", req.Title,
				"error", err,
			)
			upd.Status, upd.StatusNote = store.RequestStatusFailed, err.Error()
		}
	}
	now := time.Now().UTC()
	upd.ReviewedAt = &now

	err = s.store.UpdateMediaRequestStatus(ctx, req.ID, upd)
	recorded := err == nil
	if errors.Is(err, store.ErrRequestChanged) {
		err = nil
		if upd.ExternalID > 0 {
			err = s.store.SetMediaRequestExternal(ctx, req.ID, upd.ExternalService, upd.ExternalID)
		}
	}
	if err != nil {
		return sendResult{}, err
	}
	saved, err := s.getRequest(ctx, req.ID)
	return sendResult{saved: saved, recorded: recorded, sent: upd.ExternalService != ""}, err
}
