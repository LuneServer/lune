import { useState } from 'react';
import { Film } from 'lucide-react';
import { artworkSrcSet, artworkThumbUrl } from '../lib/artworkUrl';

/** Small poster thumbnail for an item id, with a neutral placeholder when it has no artwork (or was removed). */
export function Poster({ itemId, className = '' }: { itemId: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const baseUrl = `/api/v1/items/${encodeURIComponent(itemId)}/artwork/poster`;
  return (
    <div className={`relative shrink-0 overflow-hidden rounded-md bg-tone/[0.06] ${className}`}>
      {failed ? (
        <div className="absolute inset-0 flex items-center justify-center text-ink-muted">
          <Film className="w-1/3 h-1/3" aria-hidden="true" />
        </div>
      ) : (
        <img
          src={artworkThumbUrl(baseUrl, 360)}
          srcSet={artworkSrcSet(baseUrl, [160, 360])}
          sizes="96px"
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
