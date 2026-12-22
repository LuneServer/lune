import type { Library } from './api';

export type FirstFolderKind = Extract<Library['kind'], 'movies' | 'shows' | 'anime' | 'other'>;

/** Guesses what a folder holds from its name, or null when the name doesn't say. */
export function kindFromFolder(path: string): FirstFolderKind | null {
  const name = folderName(path).toLowerCase();
  if (name.includes('anime')) return 'anime';
  if (/\b(tv|shows?|series)\b/.test(name)) return 'shows';
  if (/\b(movies?|films?)\b/.test(name)) return 'movies';
  return null;
}

/** The last part of a path, whichever way its slashes go. */
export function folderName(path: string): string {
  return path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
}

/** The first library's name: the usual word for its kind, or the folder's own name for anything else. */
export function firstLibraryName(kind: FirstFolderKind, path: string): string {
  if (kind === 'movies') return 'Movies';
  if (kind === 'shows') return 'TV Shows';
  if (kind === 'anime') return 'Anime';
  const name = folderName(path);
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'Videos';
}
