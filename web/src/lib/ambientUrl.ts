const TMDB_IMAGE_SIZE_RE = /^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:w\d+|original)(\/.+)$/;

/**
 * Resolves the URL and cache mode to fetch when pre-blurring ambient artwork.
 * TMDB artwork is rewritten to w92 (~6 KB vs ~60–150 KB for w342/w780), which is
 * plenty for the 64px ambient canvas and avoids colliding with the poster card's
 * non-CORS w342 HTTP cache entry.
 */
export function ambientFetchTarget(
  src: string,
  pageOrigin: string,
): { url: string; cache: RequestCache } {
  const tmdbMatch = TMDB_IMAGE_SIZE_RE.exec(src);
  if (tmdbMatch) {
    return { url: `${tmdbMatch[1]}w92${tmdbMatch[2]}`, cache: 'default' };
  }
  const remote = new URL(src, pageOrigin).origin !== pageOrigin;
  return { url: src, cache: remote ? 'no-store' : 'default' };
}
