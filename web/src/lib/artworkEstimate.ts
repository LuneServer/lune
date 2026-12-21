import type { BackdropStorageEstimate } from './api';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

function scaleBytes(bytes: number): { value: number; unitIdx: number } {
  if (!bytes || bytes <= 0) return { value: 0, unitIdx: 0 };
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < UNITS.length - 1) {
    val /= 1024;
    idx++;
  }
  return { value: val, unitIdx: idx };
}

function formatScaled(value: number, unitIdx: number): string {
  return value.toFixed(value >= 10 || unitIdx === 0 ? 0 : 1);
}

/**
 * Formats a byte range compactly, e.g. "128–213 MB", "1.5–2.5 GB", or "850 MB–1.2 GB".
 */
export function formatByteRange(minBytes: number, maxBytes: number): string {
  const lo = Math.max(0, minBytes || 0);
  const hi = Math.max(lo, maxBytes || 0);
  if (hi === 0) return '0 B';
  const sLo = scaleBytes(lo);
  const sHi = scaleBytes(hi);
  const loText = formatScaled(sLo.value, sLo.unitIdx);
  const hiText = formatScaled(sHi.value, sHi.unitIdx);
  if (sLo.unitIdx === sHi.unitIdx) {
    if (loText === hiText) {
      return `${loText} ${UNITS[sHi.unitIdx]}`;
    }
    return `${loText}–${hiText} ${UNITS[sHi.unitIdx]}`;
  }
  return `${loText} ${UNITS[sLo.unitIdx]}–${hiText} ${UNITS[sHi.unitIdx]}`;
}

export function formatSingleBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const s = scaleBytes(bytes);
  return `${formatScaled(s.value, s.unitIdx)} ${UNITS[s.unitIdx]}`;
}

function pluralizeTitles(n: number): string {
  return n === 1 ? '1 title' : `${n.toLocaleString()} titles`;
}

/**
 * Returns a concise human-readable storage estimate line to render under the
 * "Download full-resolution backdrops" toggle in the Admin Console.
 */
export function formatBackdropEstimate(est: BackdropStorageEstimate): string {
  if (est.total_titles <= 0) {
    return 'No library titles with TMDB backdrops yet.';
  }
  if (est.remaining_titles <= 0) {
    const base =
      est.total_titles === 1
        ? '1 title already has a full-resolution backdrop'
        : `All ${est.total_titles.toLocaleString()} titles already have full-resolution backdrops`;
    return est.current_bytes > 0 ? `${base} (${formatSingleBytes(est.current_bytes)} on disk).` : `${base}.`;
  }
  const range = formatByteRange(est.estimated_min_bytes, est.estimated_max_bytes);
  const parts = [`Estimated additional storage: ~${range} (${pluralizeTitles(est.remaining_titles)} without HD backdrops)`];
  if (est.downloaded_titles > 0) {
    parts.push(`${est.downloaded_titles.toLocaleString()} already downloaded`);
  }
  if (est.estimated_from_observed) {
    parts.push('based on your library average');
  }
  return parts.join(' · ');
}
