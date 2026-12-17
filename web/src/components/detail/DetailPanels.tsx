import { useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { CreditPerson, DiscoverFilter, MediaItemSummary, SeriesSummary } from '../../lib/api';
import { PersonCard } from '../CastShelf';
import { MediaCard } from '../MediaCard';
import { SeriesCard } from '../SeriesCard';

const CAST_PREVIEW = 16;

/** Names as inline links ("Denis Villeneuve, Jon Spaihts" or "Drama, Sci-Fi"), each opening Discover. */
export function DiscoverLinks({
  names,
  kind,
  onDiscover,
}: {
  names: string[];
  kind: DiscoverFilter['kind'];
  onDiscover: (filter: DiscoverFilter) => void;
}) {
  return (
    <span>
      {names.map((name, i) => (
        <span key={name}>
          <button
            type="button"
            onClick={() => onDiscover({ kind, value: name })}
            className="hover:underline underline-offset-4 decoration-1 cursor-pointer"
          >
            {name}
          </button>
          {i < names.length - 1 && <span className="text-current opacity-70">, </span>}
        </span>
      ))}
    </span>
  );
}

export interface Fact {
  label: string;
  value: ReactNode;
}

/** Label-over-value facts in columns. Labels are sentence case, quieter than the values. */
export function FactList({ facts, className = '' }: { facts: Fact[]; className?: string }) {
  const shown = facts.filter((f) => f.value !== null && f.value !== undefined && f.value !== false && f.value !== '');
  if (shown.length === 0) return null;
  return (
    <dl className={`grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-4 text-[15px] ${className}`}>
      {shown.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-[13px] text-ink-muted">{f.label}</dt>
          <dd className="mt-0.5 text-ink leading-snug">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A titled block inside the Details tab. */
export function DetailBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <h3 className="text-lg font-semibold tracking-[-0.02em] text-ink">{title}</h3>
      {children}
    </section>
  );
}

/** Tone pill used in the Details tab (genres, collections, links). Not glass: it sits on the canvas. */
export const SOFT_CHIP =
  'lune-hit inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-tone/[0.07] hover:bg-tone/[0.13] text-sm font-medium text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50';

export function ExternalChip({ href, label }: { href: string; label: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label={`${label} (opens in a new tab)`} className={SOFT_CHIP}>
      {label}
      <ExternalLink className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
    </a>
  );
}

/** Cast & crew tab: the credits that matter as text, then the cast as a grid of faces. */
export function CastPanel({
  cast,
  crew,
  onDiscover,
}: {
  cast: CreditPerson[];
  crew?: Fact[];
  onDiscover: (filter: DiscoverFilter) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? cast : cast.slice(0, CAST_PREVIEW);
  return (
    <div className="space-y-8">
      {crew && <FactList facts={crew} className="lg:grid-cols-3 max-w-4xl" />}
      {cast.length > 0 && (
        <div className="space-y-6">
          <div className="grid gap-x-4 gap-y-7 grid-cols-[repeat(auto-fill,96px)] sm:gap-x-6 sm:grid-cols-[repeat(auto-fill,108px)]">
            {shown.map((p, i) => (
              <PersonCard
                key={`${p.name}-${p.role ?? ''}-${i}`}
                person={p}
                className="w-full min-w-0"
                onSelect={(name) => onDiscover({ kind: 'person', value: name })}
              />
            ))}
          </div>
          {cast.length > CAST_PREVIEW && (
            <button type="button" onClick={() => setAll((v) => !v)} className={SOFT_CHIP}>
              {all ? 'Show fewer' : `Show all ${cast.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** More like this tab: the similar titles as a poster grid. */
export function SimilarPanel({
  items,
  series,
  onSelectItem,
  onSelectSeries,
}: {
  items: MediaItemSummary[];
  series: SeriesSummary[];
  onSelectItem: (item: MediaItemSummary) => void;
  onSelectSeries: (libraryId: string, title: string, initial?: SeriesSummary) => void;
}) {
  return (
    <div className="lune-poster-grid">
      {series.map((s) => (
        <SeriesCard key={`${s.library_id}:${s.title}`} series={s} onSelect={(ser) => onSelectSeries(ser.library_id, ser.title, ser)} />
      ))}
      {items.map((it) => (
        <MediaCard key={it.id} item={it} onSelect={onSelectItem} />
      ))}
    </div>
  );
}
