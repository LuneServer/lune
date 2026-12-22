import {
  api,
  type Library,
  type LibraryFilters,
  type MediaItemSummary,
  type RatingSource,
  type SeriesSummary,
  type SortOption,
} from './api';
import type { GridViewData, LibraryLetters } from './cache';
import { LIBRARY_PAGE_SIZE, refreshSlots } from './libraryWall';

/** Cache key for a library's wall. The rating source is part of it: it changes filter and sort results. */
export function libraryGridKey(
  ratingSource: RatingSource,
  libraryId: string,
  sort: SortOption,
  filters: LibraryFilters = {},
): string {
  const parts: string[] = [];
  if (filters.genre) parts.push(`g=${filters.genre}`);
  if (filters.content_rating) parts.push(`cr=${filters.content_rating}`);
  if (filters.min_rating) parts.push(`mr=${filters.min_rating}`);
  if (filters.year) parts.push(`y=${filters.year}`);
  if (filters.decade) parts.push(`d=${filters.decade}`);
  if (filters.resolution) parts.push(`r=${filters.resolution}`);
  if (filters.hdr) parts.push('hdr=1');
  if (filters.dual_audio) parts.push('da=1');
  if (filters.watched) parts.push(`w=${filters.watched}`);
  if (filters.favorite) parts.push('fav=1');
  return `${ratingSource}|library:${libraryId}:${sort}${parts.length > 0 ? `:${parts.join('&')}` : ''}`;
}

export interface LibraryFirstPage {
  series: SeriesSummary[];
  items: MediaItemSummary[];
  /** How many films (or other single titles) the whole list holds. */
  total: number;
  letters: LibraryLetters;
}

/** One page of a library's films and other single titles; its series come whole from `listSeries`. */
export function fetchLibraryItems(
  lib: Library,
  sort: SortOption,
  filters: LibraryFilters,
  page: number,
  signal?: AbortSignal,
) {
  return api.listItems(
    {
      library_id: lib.id,
      // Episodes are on the wall as their series.
      ...(lib.kind === 'anime' ? { kind: 'movie' } : { standalone: true }),
      ...filters,
      sort,
      letters: page === 0 && sort === 'title',
      limit: LIBRARY_PAGE_SIZE,
      offset: page * LIBRARY_PAGE_SIZE,
    },
    signal,
  );
}

/** What a library's wall needs to draw at its full height: every series, the first films, and the letters. */
export async function fetchLibraryFirstPage(
  lib: Library,
  sort: SortOption,
  filters: LibraryFilters = {},
  signal?: AbortSignal,
): Promise<LibraryFirstPage> {
  const [s, i] = await Promise.all([
    lib.kind === 'movies'
      ? null
      : api.listSeries({ library_id: lib.id, ...filters, sort, letters: sort === 'title' }, signal),
    lib.kind === 'shows' ? null : fetchLibraryItems(lib, sort, filters, 0, signal),
  ]);
  return {
    series: s?.series ?? [],
    items: i?.items ?? [],
    total: i?.total ?? 0,
    letters: { series: s?.letters, items: i?.letters },
  };
}

/** A library's grid after (re)loading its first page. Titles already loaded stay in place meanwhile. */
export function libraryGrid(first: LibraryFirstPage, prev: GridViewData | undefined): GridViewData {
  return {
    series: first.series,
    items: [],
    slots: refreshSlots(prev?.slots, first.items, first.total),
    letters: first.letters,
  };
}
