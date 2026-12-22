import type { ImportSource, WatchStateExport } from './api.ts';

const SOURCE_NAMES: Record<ImportSource, string> = {
  plex: 'Plex',
  jellyfin: 'Jellyfin',
  emby: 'Emby',
  json: 'Lune file',
};

export function sourceName(source: string): string {
  return SOURCE_NAMES[source as ImportSource] ?? source;
}

/** What a file saved from Lune holds, or null when the text isn't one. */
export function readLuneFile(text: string): WatchStateExport | null {
  try {
    const parsed = JSON.parse(text) as WatchStateExport | null;
    return parsed && Array.isArray(parsed.items) ? parsed : null;
  } catch {
    return null;
  }
}

/** How a title was recognised, worth saying only when it was by name and so could be wrong. */
export function matchText(matchedBy: string | undefined): string {
  return matchedBy === 'title' ? 'Found by its title' : '';
}

const REASONS: Record<string, string> = {
  'no matching item in accessible libraries': 'Not in your libraries',
  'duplicate entry for already-matched item': 'Already counted once',
  'existing progress preserved (overwrite=false)': 'Kept what Lune already has',
  'no new watch state to apply': 'Nothing new',
};

/** Why the server left a title out. A reason not known here is shown as the server wrote it. */
export function reasonText(reason: string | undefined): string {
  return reason ? (REASONS[reason] ?? reason) : '';
}
