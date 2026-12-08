import { ExternalLink } from 'lucide-react';

/**
 * IMDb / TMDB link on detail pages. Sits in the genre chip row (same size and shape as a
 * genre chip) instead of the 48px action row, where its smaller box made the row wrap and
 * read as a different button family.
 */
export function ExternalLinkChip({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={`${label} (opens in a new tab)`}
      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border border-tone/10 hover:border-tone/25 text-sm text-ink-secondary hover:text-ink transition-colors"
    >
      {label}
      <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
    </a>
  );
}
