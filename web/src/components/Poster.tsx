import { useState } from 'react';
import { Film } from 'lucide-react';

/** Small poster thumbnail for an item id, with a neutral placeholder when it has no artwork (or was removed). */
export function Poster({ itemId, className = '' }: { itemId: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-md bg-tone/[0.06] ${className}`}>
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center text-ink-muted">
          <Film className="w-1/3 h-1/3" aria-hidden="true" />
        </div>
      ) : (
        <img
          src={`/api/v1/items/${encodeURIComponent(itemId)}/artwork/poster`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}
    </div>
  );
}

/** Round initial avatar (the history rows don't carry avatar images, only names). */
export function InitialAvatar({ name, className = 'w-8 h-8 text-[13px]' }: { name: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full bg-tone/[0.1] text-ink font-medium shrink-0 ${className}`}
      aria-hidden="true"
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}
