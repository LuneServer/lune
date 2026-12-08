import type { ReactNode } from 'react';

/**
 * A wrapping metadata line ("IMDb 8.6 · TV-14 · 2019 · 2 Seasons") whose "·" separators
 * never start or end a line. Each item draws its separator before itself; the row is
 * pulled left by one separator width and the wrapper clips it, so the separator of the
 * first item on every line falls outside the box. Styles: `.lune-meta*` in index.css.
 */
export function MetaLine({ items, className = '' }: { items: ReactNode[]; className?: string }) {
  const shown = items.filter((it) => it !== null && it !== undefined && it !== false && it !== '');
  if (shown.length === 0) return null;
  return (
    <div className={`lune-meta ${className}`}>
      <div className="lune-meta-row">
        {shown.map((it, i) => (
          <span key={i} className="lune-meta-item">
            {it}
          </span>
        ))}
      </div>
    </div>
  );
}
