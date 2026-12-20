import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ChunkErrorBoundary } from './components/ChunkErrorBoundary';
import './index.css';

// After a deploy, an open tab can request an older hashed chunk that no longer exists (404).
// Vite dispatches `vite:preloadError` when a dynamic import fails; reload once (guarded in
// sessionStorage so a broken server can never cause a reload loop).
const CHUNK_RELOAD_KEY = 'lune_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

window.addEventListener('vite:preloadError', (event) => {
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    if (Number.isFinite(last) && Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) {
      return;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    event.preventDefault();
    window.location.reload();
  } catch {
    // Storage unavailable; let the route ErrorBoundary surface a manual Reload button.
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ChunkErrorBoundary>
      <App />
    </ChunkErrorBoundary>
  </StrictMode>,
);
