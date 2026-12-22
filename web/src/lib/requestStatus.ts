import type { ArrInstanceConfig, DiscoverItem, DiscoverSort, MediaRequest, RequestsConfig, RequestStatus } from './api';

/**
 * Plain words for requests: what each status is called, where it belongs in a list, and why a
 * request couldn't be sent. Used by the Requests page and the Console.
 */

export type RequestTone = 'healthy' | 'telemetry' | 'warning' | 'danger' | 'idle';

export interface StatusText {
  label: string;
  tone: RequestTone;
  detail?: string;
}

/** The three lists under "Yours". Anything the web client doesn't know yet is still on its way. */
export type MineSection = 'on_the_way' | 'ready' | 'not_added';

export function mineSection(status: string): MineSection {
  if (status === 'available') return 'ready';
  if (status === 'declined' || status === 'failed') return 'not_added';
  return 'on_the_way';
}

export type RequestCounts = Partial<Record<RequestStatus, number>>;

export function countOnTheWay(counts: RequestCounts | undefined): number {
  return (counts?.pending ?? 0) + (counts?.approved ?? 0) + (counts?.processing ?? 0);
}

/** The Console's filters. Failed requests are open: they were approved and can be sent again. */
export type RequestGroup = 'open' | 'added' | 'declined';

export function countGroup(counts: RequestCounts | undefined, group: RequestGroup): number {
  if (group === 'added') return counts?.available ?? 0;
  if (group === 'declined') return counts?.declined ?? 0;
  return countOnTheWay(counts) + (counts?.failed ?? 0);
}

/** Moves one request from one status to another (or out, when deleted) in a set of counts. */
export function moveCount(counts: RequestCounts, from: RequestStatus, to?: RequestStatus): RequestCounts {
  const next = { ...counts, [from]: Math.max(0, (counts[from] ?? 0) - 1) };
  if (to) next[to] = (next[to] ?? 0) + 1;
  return next;
}

/** Requests loaded so far for one list. */
export interface RequestPage {
  requests: MediaRequest[];
  hasMore: boolean;
  counts: RequestCounts;
}

const DAY = 86_400_000;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * "10 minutes ago", "an hour ago", "yesterday", "3 days ago", then a date. With `inSentence` the
 * date reads "on 12 March", for text like "You asked on 12 March".
 */
export function timeAgo(iso: string | undefined, now = Date.now(), inSentence = false): string {
  const ts = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(ts)) return '';
  const minutes = Math.floor(Math.max(0, now - ts) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
  // Rounded, so a daylight-saving change can't lose a day.
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  const hours = Math.floor(minutes / 60);
  if (days === 0 || hours < 6) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const date = new Date(ts).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'long',
    ...(new Date(ts).getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  });
  return inSentence ? `on ${date}` : date;
}

export function mediaTypeLabel(mediaType: 'movie' | 'tv', isAnime: boolean): string {
  if (isAnime) return 'Anime';
  return mediaType === 'movie' ? 'Movie' : 'Series';
}

/** The app a request was, or would be, sent to. */
export function serviceName(req: Pick<MediaRequest, 'external_service' | 'media_type'>): 'Radarr' | 'Sonarr' {
  if (req.external_service?.startsWith('radarr')) return 'Radarr';
  if (req.external_service?.startsWith('sonarr')) return 'Sonarr';
  return req.media_type === 'movie' ? 'Radarr' : 'Sonarr';
}

/** Radarr's or Sonarr's error in a few plain words; the exact text goes under "Show details". */
export function failureReason(note: string | undefined, service: string): string {
  const n = (note ?? '').toLowerCase();
  if (/already been added|already exists/.test(n)) return `${service} already has this title`;
  if (/http 40[13]\b/.test(n)) return `${service} didn’t accept the API key`;
  if (/api key is required|url is required|invalid url|url must use|must be configured/.test(n)) {
    return `${service} isn’t fully set up`;
  }
  if (/returned no series|http 404\b/.test(n)) return `${service} couldn’t find this title`;
  if (/http 4\d\d\b/.test(n)) return `${service} turned it down`;
  if (
    /http 5\d\d\b|deadline exceeded|timeout|timed out|connection re(fused|set)|no such host|unreachable|dial tcp|\beof\b/.test(n)
  ) {
    return `${service} didn’t answer`;
  }
  return `Couldn’t be sent to ${service}`;
}

function quoted(note: string): string {
  return `“${note.trim()}”`;
}

/** Being sent to Radarr or Sonarr this moment, and not turned down meanwhile. */
export function isBeingSent(req: Pick<MediaRequest, 'sending' | 'status'>): boolean {
  return req.sending === true && req.status !== 'declined';
}

/** What the person who asked reads about their own request. */
export function requesterStatus(req: MediaRequest, now = Date.now()): StatusText {
  const reviewer = req.reviewed_by_name;
  const reviewed = timeAgo(req.reviewed_at, now, true);
  if (isBeingSent(req)) return { label: 'Approved', tone: 'telemetry', detail: 'It’s being sent for download now.' };
  switch (req.status) {
    case 'pending':
      return { label: 'Waiting for approval', tone: 'warning', detail: `You asked ${timeAgo(req.created_at, now, true)}` };
    case 'processing':
      return {
        label: 'Downloading',
        tone: 'telemetry',
        detail:
          reviewer && req.reviewed_by !== req.user_id
            ? `Approved by ${reviewer}, ${reviewed}`
            : `You asked ${timeAgo(req.created_at, now, true)}`,
      };
    case 'approved':
      return { label: 'Approved', tone: 'idle', detail: 'Not ready yet. It’s added when a copy turns up.' };
    case 'available':
      return { label: `Added ${timeAgo(req.updated_at, now, true)}`, tone: 'healthy' };
    case 'declined': {
      const by = [reviewer, reviewed].filter(Boolean).join(', ');
      return {
        label: 'Declined',
        tone: 'danger',
        detail: req.status_note ? `${quoted(req.status_note)} ${by}`.trim() : by ? `By ${by}` : undefined,
      };
    }
    case 'failed':
      return {
        label: 'Couldn’t be sent to the download app',
        tone: 'danger',
        detail: 'The admin has been told. There is nothing you need to do.',
      };
    default:
      return { label: 'Asked for', tone: 'idle', detail: `You asked ${timeAgo(req.created_at, now, true)}` };
  }
}

/** What an admin reads about anyone's request. */
export function adminStatus(req: MediaRequest, now = Date.now()): StatusText {
  const service = serviceName(req);
  if (isBeingSent(req)) return { label: `Being sent to ${service}`, tone: 'telemetry' };
  switch (req.status) {
    case 'pending':
      return { label: 'Waiting for you', tone: 'warning' };
    case 'processing':
      return { label: 'Downloading', tone: 'telemetry' };
    case 'approved':
      return req.external_id
        ? { label: `Sent to ${service}`, tone: 'idle', detail: 'Not downloading yet' }
        : { label: 'Approved', tone: 'idle', detail: 'Waiting for you to add it' };
    case 'available':
      return { label: `Added ${timeAgo(req.updated_at, now, true)}`, tone: 'healthy' };
    case 'declined':
      return {
        label: 'Declined',
        tone: 'idle',
        detail: req.external_id
          ? [
              req.status_note && quoted(req.status_note),
              `${service} already has it and may still download it. To stop that, remove it in ${service}.`,
            ]
              .filter(Boolean)
              .join(' ')
          : req.status_note
            ? quoted(req.status_note)
            : req.reviewed_by_name
              ? `By ${req.reviewed_by_name}`
              : undefined,
      };
    case 'failed':
      return { label: failureReason(req.status_note, service), tone: 'danger' };
    default:
      return { label: 'Open', tone: 'idle' };
  }
}

/** The one line under a Browse poster that has been asked for. */
export function discoverStatus(status: string, isAdmin: boolean): StatusText {
  switch (status) {
    case 'pending':
      return { label: 'Waiting for approval', tone: 'warning' };
    case 'processing':
      return { label: 'Downloading', tone: 'telemetry' };
    case 'approved':
      return { label: 'Approved', tone: 'idle' };
    case 'failed':
      return isAdmin
        ? { label: 'Couldn’t be sent', tone: 'danger' }
        : { label: 'Waiting for the admin', tone: 'warning' };
    default:
      return { label: 'Asked for', tone: 'idle' };
  }
}

/** Declined requests the person has asked for again since; the newer one is the answer. */
export function withoutReplaced(declined: MediaRequest[], others: MediaRequest[]): MediaRequest[] {
  const key = (r: MediaRequest) => `${r.media_type}:${r.tmdb_id}`;
  const newest = new Map<string, number>();
  for (const r of [...others, ...declined]) {
    newest.set(key(r), Math.max(newest.get(key(r)) ?? 0, Date.parse(r.created_at) || 0));
  }
  return declined.filter((r) => (Date.parse(r.created_at) || 0) >= (newest.get(key(r)) ?? 0));
}

/** Enough of a Discover title to open the request sheet again for a declined request. */
export function asDiscoverItem(req: MediaRequest): DiscoverItem {
  return {
    media_type: req.media_type,
    tmdb_id: req.tmdb_id,
    title: req.title,
    original_title: req.original_title,
    year: req.year,
    overview: req.overview,
    poster_url: req.poster_url,
    backdrop_url: req.backdrop_url,
    is_anime: req.is_anime,
    in_library: false,
  };
}

// ---------------------------------------------------------------- Browse filters

export type DiscoverTab = 'trending' | 'movies' | 'tv' | 'anime';
export type Availability = 'all' | 'requestable' | 'available';

export interface BrowseFilters {
  sort: DiscoverSort;
  genre: number;
  year: number;
  dateFrom: string;
  dateTo: string;
  minRating: number;
  language: string;
  availability: Availability;
}

export const NO_FILTERS: BrowseFilters = {
  sort: 'popularity',
  genre: 0,
  year: 0,
  dateFrom: '',
  dateTo: '',
  minRating: 0,
  language: '',
  availability: 'all',
};

export interface Genre {
  id: number;
  name: string;
}

const MOVIE_GENRES: Genre[] = [
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' },
  { id: 27, name: 'Horror' },
  { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' },
  { id: 10749, name: 'Romance' },
  { id: 878, name: 'Sci-Fi' },
  { id: 53, name: 'Thriller' },
  { id: 10752, name: 'War' },
  { id: 37, name: 'Western' },
];

const TV_GENRES: Genre[] = [
  { id: 10759, name: 'Action & Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 10762, name: 'Kids' },
  { id: 9648, name: 'Mystery' },
  { id: 10765, name: 'Sci-Fi & Fantasy' },
  { id: 10768, name: 'War & Politics' },
  { id: 37, name: 'Western' },
];

/** Trending mixes films and series: the film genres, plus Kids, which only series have. */
const MIXED_GENRES = [...MOVIE_GENRES, { id: 10762, name: 'Kids' }].sort((a, b) => a.name.localeCompare(b.name));

export function genresForTab(tab: DiscoverTab): Genre[] {
  if (tab === 'trending') return MIXED_GENRES;
  if (tab === 'tv') return TV_GENRES;
  if (tab === 'anime') return TV_GENRES.filter((g) => g.id !== 16);
  return MOVIE_GENRES;
}

const TV_GENRE: Record<number, number> = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768 };
const MOVIE_GENRE: Record<number, number> = { 10759: 28, 10765: 878, 10768: 10752 };

/** The chosen genre's nearest match in another tab (Action becomes Action & Adventure), or 0. */
export function genreForTab(genre: number, tab: DiscoverTab): number {
  const ids = new Set(genresForTab(tab).map((g) => g.id));
  for (const id of [genre, TV_GENRE[genre], MOVIE_GENRE[genre]]) {
    if (id && ids.has(id)) return id;
  }
  return 0;
}

// ---------------------------------------------------------------- Radarr and Sonarr settings

export type ArrSlot = 'radarr' | 'sonarr' | 'radarr_anime' | 'sonarr_anime';

/** One line for a connection: "Connected · HD-1080p · /media/movies". */
export function connectionSummary(
  slot: ArrInstanceConfig,
  profileName: string | undefined,
  answered: boolean | undefined,
): { tone: 'healthy' | 'warning' | 'idle' | 'danger'; text: string } {
  if (!slot.enabled) return { tone: 'idle', text: slot.url ? 'Turned off' : 'Not connected' };
  if (!slot.url.trim() || !(slot.has_api_key || slot.api_key.trim()) || !slot.quality_profile_id || !slot.root_folder) {
    return { tone: 'warning', text: 'Not finished. Open it to fill in what’s missing.' };
  }
  const rest = [profileName, slot.root_folder].filter(Boolean).join(' · ');
  if (answered === undefined) return { tone: 'idle', text: `Checking… · ${rest}` };
  return answered ? { tone: 'healthy', text: `Connected · ${rest}` } : { tone: 'danger', text: `Not answering · ${rest}` };
}

/** Where anime goes, in one line. */
export function animeSummary(cfg: RequestsConfig): string {
  const part = (main: 'radarr' | 'sonarr', noun: string): { own: boolean; text: string } => {
    const app = main === 'radarr' ? 'Radarr' : 'Sonarr';
    if (cfg[`${main}_anime`].enabled) return { own: true, text: `${noun} go to a separate ${app}` };
    const m = cfg[main];
    if (m.enabled && (m.anime_quality_profile_id || m.anime_root_folder)) {
      const what = [m.anime_quality_profile_id && 'quality', m.anime_root_folder && 'folder'].filter(Boolean).join(' and ');
      return { own: true, text: `${noun} use their own ${what} in ${app}` };
    }
    return { own: false, text: `${noun} go with everything else` };
  };
  const movies = part('radarr', 'Movies');
  const series = part('sonarr', 'Series');
  if (!movies.own && !series.own) return 'Goes to the same places as everything else';
  return `${movies.text}. ${series.text}.`;
}

/**
 * Whether a Radarr or Sonarr form needs its API key typed: there is none saved, or the address now
 * points at another server, which the saved key is never sent to.
 */
export function needsApiKey(saved: { url: string; has_api_key?: boolean }, url: string): boolean {
  if (!url.trim()) return false;
  if (!saved.has_api_key) return true;
  if (url.trim() === saved.url.trim()) return false;
  try {
    const [next, before] = [new URL(url.trim()).origin, new URL(saved.url.trim()).origin];
    // "null" is what an address without http:// gives, so two of those say nothing.
    return next === 'null' || next !== before;
  } catch {
    return true;
  }
}
