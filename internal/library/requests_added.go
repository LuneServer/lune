package library

import (
	"context"
	"errors"

	"github.com/LuneServer/lune/internal/store"
)

// MarkAddedRequests marks open requests available when their title is already in a library the person
// who asked can open, and tells them. Scans only do that for files they add or change, so this catches
// requests that missed it, such as ones that failed before failed requests counted as open. It reads
// the catalog once per person and media type with an open request, and running it again changes nothing.
func (s *Service) MarkAddedRequests(ctx context.Context) (int, error) {
	open, err := s.store.ListOpenMediaRequests(ctx)
	if err != nil {
		return 0, err
	}
	type asker struct{ userID, mediaType string }
	byAsker := make(map[asker][]store.MediaRequest)
	for _, r := range open {
		k := asker{r.UserID, r.MediaType}
		byAsker[k] = append(byAsker[k], r)
	}

	var added []store.MediaRequestWithUser
	for k, reqs := range byAsker {
		user, err := s.store.GetUserByID(ctx, k.userID)
		if errors.Is(err, store.ErrNotFound) {
			continue
		}
		if err != nil {
			return 0, err
		}
		allowed, unrestricted, err := s.store.AccessibleLibraryIDs(ctx, user)
		if err != nil {
			return 0, err
		}
		ids := make([]int, len(reqs))
		for i, r := range reqs {
			ids[i] = r.TMDBID
		}
		found, err := s.store.FindLocalMediaByTMDBAndType(ctx, k.mediaType, ids, allowed, !unrestricted)
		if err != nil {
			return 0, err
		}
		for _, r := range reqs {
			if _, ok := found[r.TMDBID]; !ok {
				continue
			}
			err := s.store.UpdateMediaRequestStatus(ctx, r.ID, store.MediaRequestStatusUpdate{
				From:   []string{r.Status},
				Status: store.RequestStatusAvailable,
			})
			if errors.Is(err, store.ErrRequestChanged) {
				continue
			}
			if err != nil {
				return 0, err
			}
			if saved, err := s.store.GetMediaRequest(ctx, r.ID); err == nil {
				added = append(added, saved)
			}
		}
	}
	s.requestsAvailable(added)
	return len(added), nil
}

// requestsAvailable runs the hook that tells people their requests can be watched.
func (s *Service) requestsAvailable(reqs []store.MediaRequestWithUser) {
	if len(reqs) == 0 {
		return
	}
	s.mu.Lock()
	hook := s.onRequestsAvailable
	s.mu.Unlock()
	if hook != nil {
		hook(reqs)
	}
}
