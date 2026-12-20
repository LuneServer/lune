import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import { deployConfirmed, mayAutoReload } from './lib/chunkReload';
import './index.css';

// After a deploy, an open tab can request an older hashed chunk that no longer exists (404).
// Vite dispatches `vite:preloadError` for every failed dynamic import; the error still reaches
// the caller (error boundary, player error, or a swallowed warm-up). Reload only once a deploy
// is confirmed, never mid-playback or offline, and at most once per 30 s (sessionStorage guard)
// so a broken server can never cause a reload loop.
const CHUNK_RELOAD_KEY = 'lune_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;
let reloadCheckRunning = false;

window.addEventListener('vite:preloadError', (event) => {
  if (reloadCheckRunning || !mayAutoReload(window.location.pathname, navigator.onLine)) return;
  const payload = (event as Event & { payload?: unknown }).payload;
  reloadCheckRunning = true;
  void deployConfirmed(payload)
    .then((confirmed) => {
      // Re-check: the user may have started playback while the check ran.
      if (!confirmed || !mayAutoReload(window.location.pathname, navigator.onLine)) return;
      const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
      if (Number.isFinite(last) && Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) return;
      window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
      window.location.reload();
    })
    .catch(() => {
      // Storage unavailable: the error boundary's Reload button covers it.
    })
    .finally(() => {
      reloadCheckRunning = false;
    });
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChunkErrorBoundary>
      <App />
    </ChunkErrorBoundary>
  </StrictMode>,
);
