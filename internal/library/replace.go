package library

import (
	"sync"

	"github.com/LuneServer/lune/internal/store"
)

// missingItemMatcher matches newly discovered files against items whose old paths
// disappeared during the same scan so a file upgrade or rename keeps the existing item ID,
// watch progress, marks, locked metadata, and created_at timestamp.
type missingItemMatcher struct {
	mu      sync.Mutex
	byKey   map[string][]*store.MediaItem
	claimed map[string]bool
}

func newMissingItemMatcher(items []store.MediaItem) *missingItemMatcher {
	m := &missingItemMatcher{
		byKey:   make(map[string][]*store.MediaItem, len(items)),
		claimed: make(map[string]bool, len(items)),
	}
	for i := range items {
		it := &items[i]
		for _, k := range store.MediaIdentityKeys(*it) {
			m.byKey[k] = append(m.byKey[k], it)
		}
	}
	return m
}

// claim finds and reserves the first unclaimed missing item matching candidate's logical
// identity (strongest key first).
func (m *missingItemMatcher) claim(candidate store.MediaItem) (store.MediaItem, bool) {
	if m == nil {
		return store.MediaItem{}, false
	}
	keys := store.MediaIdentityKeys(candidate)
	if len(keys) == 0 {
		return store.MediaItem{}, false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, k := range keys {
		for _, old := range m.byKey[k] {
			if !m.claimed[old.ID] {
				m.claimed[old.ID] = true
				return *old, true
			}
		}
	}
	return store.MediaItem{}, false
}

func (m *missingItemMatcher) isClaimed(id string) bool {
	if m == nil {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.claimed[id]
}
