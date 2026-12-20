/**
 * Appends a width hint (`w=...`) to same-origin Lune artwork URLs so poster cards,
 * list thumbnails, and hero surfaces download appropriately sized images when the
 * server supports resizing. Older servers ignore unknown query params cleanly.
 */
export function artworkThumbUrl(
  url: string | undefined,
  width: 160 | 360 | 720 | 1280,
): string | undefined {
  if (!url) return undefined;
  if (!url.startsWith('/api/v1/')) return url;
  if (!url.includes('/artwork/')) return url;
  if (url.includes('/artwork/chapters/')) return url;
  if (/[?&]w=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}w=${width}`;
}
