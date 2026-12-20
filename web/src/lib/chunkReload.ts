/**
 * Recovery from stale code-split chunks after a server deploy. An open tab still references the
 * previous build's hashed `/assets/*` files, which the server now answers with 404; Vite reports
 * each failed dynamic import as a `vite:preloadError` event.
 */

/** Extracts the failed asset URL from a Vite preload error, when the browser includes one. */
export function failedAssetUrl(err: unknown, origin: string): string | null {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  // Chrome: "Failed to fetch dynamically imported module: https://host/assets/x.js"
  // Firefox: "error loading dynamically imported module: https://host/assets/x.js"
  // Vite CSS: "Unable to preload CSS for /assets/x.css". Safari gives no URL at all.
  const match = message.match(/(https?:\/\/[^\s'"]+|\/assets\/[^\s'"]+)/);
  if (!match) return null;
  try {
    const url = new URL(match[1], origin);
    return url.origin === origin ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Whether an automatic reload may even be considered. Never mid-playback (the player and the
 * error boundaries show their own errors there) and never offline (a reload would only land on
 * the browser's offline page).
 */
export function mayAutoReload(pathname: string, online: boolean): boolean {
  return online && !pathname.startsWith('/watch/');
}

/** Entry script of a build's index.html, e.g. `/assets/index-abc123.js`. */
export function entryScriptSrc(html: string): string | null {
  const match = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/);
  return match ? match[1] : null;
}

/**
 * Confirms that a newer build was deployed: the failed asset now returns 404, or (when the
 * browser gave no URL) index.html references a different entry script than the running one.
 * Network errors and anything else return false, so a flaky connection never reloads the tab.
 */
export async function deployConfirmed(err: unknown, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const assetUrl = failedAssetUrl(err, window.location.origin);
    if (assetUrl) {
      const res = await fetchImpl(assetUrl, { method: 'HEAD', cache: 'no-store' });
      return res.status === 404;
    }
    const running = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
    if (!running) return false;
    const res = await fetchImpl('/', { cache: 'no-store' });
    if (!res.ok) return false;
    const latest = entryScriptSrc(await res.text());
    return latest !== null && new URL(latest, window.location.origin).href !== running.src;
  } catch {
    return false;
  }
}

/**
 * Whether an error came from loading a code-split chunk. React.lazy caches the rejected import,
 * so retrying the render can't recover from one: only a reload can.
 */
export function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'ChunkLoadError') return true;
  return /dynamically imported module|Importing a module script failed|Unable to preload CSS|error loading dynamically imported/i.test(
    err.message,
  );
}
