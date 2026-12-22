import { useEffect, useState } from 'react';
import type { CreditPerson } from '../lib/api';
import { MediaShelf } from './MediaShelf';

const RETRY_DELAYS_MS = [800, 2000];

interface Props {
  title?: string;
  people: CreditPerson[];
  onSelectPerson?: (name: string) => void;
}

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function PersonCard({
  person,
  onSelect,
  className = 'w-[116px] sm:w-[132px] shrink-0 snap-start',
}: {
  person: CreditPerson;
  onSelect?: (name: string) => void;
  /** Width and placement; the shelf default is a fixed-width snap card. */
  className?: string;
}) {
  const [retryCount, setRetryCount] = useState(0);
  const [imgState, setImgState] = useState<'loading' | 'retrying' | 'failed'>('loading');

  useEffect(() => {
    setRetryCount(0);
    setImgState('loading');
  }, [person.photo_url]);

  useEffect(() => {
    if (imgState !== 'retrying') return;
    const delay = RETRY_DELAYS_MS[retryCount] ?? 2000;
    const timer = window.setTimeout(() => {
      setRetryCount((c) => c + 1);
      setImgState('loading');
    }, delay);
    return () => window.clearTimeout(timer);
  }, [imgState, retryCount]);

  const imgSrc =
    person.photo_url && retryCount > 0
      ? `${person.photo_url}${person.photo_url.includes('?') ? '&' : '?'}retry=${retryCount}`
      : person.photo_url;

  const handleImgError = () => {
    if (retryCount < RETRY_DELAYS_MS.length) {
      setImgState('retrying');
    } else {
      setImgState('failed');
    }
  };

  const inner = (
    <>
      <div className="aspect-square w-full rounded-full overflow-hidden bg-tone/[0.07] grid place-items-center shadow-[0_12px_28px_-14px_rgba(0,0,0,0.5)]">
        {imgSrc && imgState === 'loading' ? (
          <img
            src={imgSrc}
            alt=""
            loading="lazy"
            decoding="async"
            onError={handleImgError}
            className="w-full h-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.04] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
          />
        ) : (
          <span className="text-xl font-semibold tracking-wide text-ink-muted select-none">{initialsFor(person.name)}</span>
        )}
      </div>
      <div className="px-0.5 space-y-0.5 text-center">
        <div className="text-[13px] font-semibold text-ink leading-snug line-clamp-2 group-hover:underline underline-offset-4 decoration-1">
          {person.name}
        </div>
        {person.role && <div className="text-xs text-ink-muted leading-snug line-clamp-2">{person.role}</div>}
      </div>
    </>
  );

  if (onSelect) {
    return (
      <button
        type="button"
        onClick={() => onSelect(person.name)}
        className={`group ${className} flex flex-col gap-2.5 cursor-pointer rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50`}
      >
        {inner}
      </button>
    );
  }

  return (
    <div className={`${className} flex flex-col gap-2.5`}>{inner}</div>
  );
}

export function CastShelf({ title = 'Cast and crew', people, onSelectPerson }: Props) {
  if (!people || people.length === 0) return null;

  return (
    <MediaShelf
      itemCount={people.length}
      header={
        <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{title}</h2>
      }
    >
      {people.map((person, idx) => (
        <PersonCard
          key={`${person.name}-${person.role ?? ''}-${person.photo_url ?? ''}-${idx}`}
          person={person}
          onSelect={onSelectPerson}
        />
      ))}
    </MediaShelf>
  );
}
