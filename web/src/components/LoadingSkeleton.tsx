import type { ReactNode } from 'react';

/**
 * Shared loading skeletons and empty-state gate so views never flash an empty state ("is empty",
 * "No ...", "Nothing ...") while their initial data is still in flight.
 */

export function PosterGridSkeleton({
  count = 12,
  wall = false,
  className = '',
}: {
  count?: number;
  /** True inside LibraryPage's narrower wall grid beside the preview card. */
  wall?: boolean;
  className?: string;
}) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading titles"
      className={`${wall ? 'lune-wall' : 'lune-poster-grid'} ${className}`}
    >
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="animate-pulse">
          <div className="aspect-[2/3] w-full rounded-2xl bg-tone/[0.07]" />
          <div className="pt-2.5 space-y-1.5">
            <div className="h-3.5 w-3/4 rounded-full bg-tone/[0.08]" />
            <div className="h-3 w-1/3 rounded-full bg-tone/[0.06]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ListRowsSkeleton({ count = 6, className = '' }: { count?: number; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading" className={`divide-y divide-tone/[0.06] ${className}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="py-3.5 flex items-center gap-3.5 animate-pulse">
          <div className="w-10 h-14 shrink-0 rounded-lg bg-tone/[0.08]" />
          <div className="flex-1 min-w-0 space-y-2">
            <div className="h-3.5 w-48 max-w-[60%] rounded-full bg-tone/[0.08]" />
            <div className="h-3 w-32 max-w-[40%] rounded-full bg-tone/[0.06]" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function CompactRowsSkeleton({ count = 4, className = '' }: { count?: number; className?: string }) {
  return (
    <div aria-busy="true" aria-label="Loading" className={`divide-y divide-tone/[0.06] ${className}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="py-3 flex items-center justify-between gap-4 animate-pulse">
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="h-3.5 w-44 max-w-[65%] rounded-full bg-tone/[0.08]" />
            <div className="h-3 w-64 max-w-[85%] rounded-full bg-tone/[0.06]" />
          </div>
          <div className="h-4 w-16 rounded-full bg-tone/[0.06] shrink-0" />
        </div>
      ))}
    </div>
  );
}

export function LibraryWallSkeleton({ viewMode = 'poster' }: { viewMode?: 'poster' | 'list' }) {
  if (viewMode === 'list') {
    return <ListRowsSkeleton count={8} className="relative mt-5" />;
  }
  return (
    <div
      aria-busy="true"
      aria-label="Loading library"
      className="relative mt-6 xl:flex-1 xl:min-h-0 xl:grid xl:grid-cols-[minmax(340px,400px)_minmax(0,1fr)] 2xl:grid-cols-[440px_minmax(0,1fr)] xl:gap-8"
    >
      <div className="hidden xl:flex flex-col rounded-[28px] bg-surface/60 border border-tone/[0.08] overflow-hidden animate-pulse">
        <div className="aspect-video w-full bg-tone/[0.07]" />
        <div className="p-6 space-y-3">
          <div className="h-7 w-2/3 rounded-xl bg-tone/[0.09]" />
          <div className="h-3.5 w-1/2 rounded-full bg-tone/[0.07]" />
          <div className="h-3.5 w-full rounded-full bg-tone/[0.06]" />
          <div className="h-3.5 w-5/6 rounded-full bg-tone/[0.06]" />
          <div className="pt-3 flex gap-2.5">
            <div className="h-11 w-28 rounded-full bg-tone/[0.1]" />
            <div className="h-11 w-24 rounded-full bg-tone/[0.07]" />
          </div>
        </div>
      </div>
      <div className="min-w-0">
        <PosterGridSkeleton count={15} wall />
      </div>
    </div>
  );
}

export function LibraryPageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading library" className="relative space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4 animate-pulse">
        <div className="space-y-2.5">
          <div className="h-10 w-44 rounded-xl bg-tone/[0.09]" />
          <div className="h-4 w-28 rounded-full bg-tone/[0.06]" />
        </div>
        <div className="flex gap-2">
          <div className="h-10 w-24 rounded-full bg-tone/[0.07]" />
          <div className="h-10 w-24 rounded-full bg-tone/[0.07]" />
          <div className="h-10 w-24 rounded-full bg-tone/[0.07]" />
        </div>
      </div>
      <div className="flex gap-2 animate-pulse">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-9 w-24 rounded-full bg-tone/[0.07]" />
        ))}
      </div>
      <LibraryWallSkeleton />
    </div>
  );
}

export function HomePageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading home" className="space-y-10 animate-pulse">
      <div className="rounded-[28px] bg-tone/[0.05] border border-tone/[0.07] h-[280px] sm:h-[360px]" />
      {[0, 1].map((row) => (
        <div key={row} className="space-y-4">
          <div className="h-5 w-48 rounded-full bg-tone/[0.08]" />
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i}>
                <div className="aspect-[2/3] w-full rounded-2xl bg-tone/[0.07]" />
                <div className="pt-2.5 space-y-1.5">
                  <div className="h-3.5 w-3/4 rounded-full bg-tone/[0.08]" />
                  <div className="h-3 w-1/3 rounded-full bg-tone/[0.06]" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function RouteFallback() {
  return (
    <div aria-busy="true" aria-label="Loading page" className="py-12 space-y-6 animate-pulse">
      <div className="h-9 w-48 rounded-xl bg-tone/[0.08]" />
      <div className="h-4 w-72 max-w-full rounded-full bg-tone/[0.06]" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
        <div className="h-36 rounded-[24px] bg-tone/[0.06]" />
        <div className="h-36 rounded-[24px] bg-tone/[0.06]" />
      </div>
    </div>
  );
}

/**
 * Renders `skeleton` while initial data has not loaded yet, `empty` only once loaded with zero items,
 * and `children` once data exists (optionally keeping previous content dimmed while refreshing).
 */
export function LoadedContent({
  loading,
  isEmpty,
  skeleton,
  empty,
  children,
}: {
  loading: boolean;
  isEmpty: boolean;
  skeleton: ReactNode;
  empty: ReactNode;
  children: ReactNode;
}) {
  if (loading && isEmpty) return <>{skeleton}</>;
  if (isEmpty) return <>{empty}</>;
  return <>{children}</>;
}
