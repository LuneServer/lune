export type ArtworkWidth = 160 | 360 | 720 | 1280 | 1920 | 2560;

const TMDB_IMAGE_SIZE_RE = /^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:w\d+|h\d+|original)(\/.+)$/;

function isResizableArtworkUrl(url: string): boolean {
  if (!url.startsWith('/api/v1/')) return false;
  if (!url.includes('/artwork/')) return false;
  if (url.includes('/artwork/chapters/')) return false;
  if (/[?&]w=/.test(url)) return false;
  return true;
}

/**
 * Appends a width hint (`w=...`) to same-origin Lune artwork URLs so poster cards,
 * list thumbnails, and hero surfaces download appropriately sized images when the
 * server supports resizing. Older servers ignore unknown query params cleanly.
 */
export function artworkThumbUrl(
  url: string | undefined,
  width: ArtworkWidth,
): string | undefined {
  if (!url) return undefined;
  if (!isResizableArtworkUrl(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
}

/**
 * Builds a responsive `srcSet` string with width descriptors (`...w=720 720w, ...`)
 * for same-origin Lune artwork URLs so the browser picks the right bucket for the
 * element's rendered CSS width and device pixel ratio.
 */
export function artworkSrcSet(
  url: string | undefined,
  widths: readonly ArtworkWidth[],
): string | undefined {
  if (!url || widths.length === 0 || !isResizableArtworkUrl(url)) return undefined;
  const sep = url.includes('?') ? '&' : '?';
  return widths.map((w) => `${url}${sep}w=${w} ${w}w`).join(', ');
}

/**
 * The next size up (`w=1920`) for a picture already showing at `w=1280`, or undefined when that copy is
 * sharp enough. `cssWidth` is the picture's width on the page. A stretch of up to 10% doesn't show.
 */
export function sharperArtworkUrl(url: string | undefined, cssWidth: number, pixelRatio: number): string | undefined {
  if (!url || !isResizableArtworkUrl(url) || cssWidth * pixelRatio <= 1280 * 1.1) return undefined;
  return artworkThumbUrl(url, 1920);
}

/**
 * Builds a responsive `srcSet` string for remote TMDB image URLs (`https://image.tmdb.org/t/p/...`)
 * using TMDB's native width buckets (e.g. `w342`, `w500`, `w780`, `w1280`).
 */
export function tmdbSrcSet(
  url: string | undefined,
  variants: readonly (readonly [size: string, width: number])[],
): string | undefined {
  if (!url || variants.length === 0) return undefined;
  const m = TMDB_IMAGE_SIZE_RE.exec(url);
  if (!m) return undefined;
  const [, prefix, rest] = m;
  return variants.map(([size, width]) => `${prefix}${size}${rest} ${width}w`).join(', ');
}
