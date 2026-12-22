/* Where Back goes on a title page and what it is called, and when a library link is dead. */

/** Accessible name for a Back control. `label` is where it goes, or just "Back" when that has no name. */
export function backName(label: string): string {
  return label === 'Back' ? label : `Back to ${label}`;
}

/**
 * The page behind a series reached by a direct link: its library, or Home when this person has no such
 * library (removed, or off limits). Kept as the library while the list is still loading.
 */
export function libraryOrHome(
  libraryId: string,
  libraries: readonly { id: string }[],
  librariesLoaded: boolean,
): { kind: 'library'; libraryId: string } | { kind: 'home' } {
  return librariesLoaded && !libraries.some((l) => l.id === libraryId) ? { kind: 'home' } : { kind: 'library', libraryId };
}

/**
 * Whether a list the server just gave shows that a linked library is gone. A list that failed to load
 * (`null`) says nothing about it.
 */
export function isLibraryGone(libraryId: string, fetched: readonly { id: string }[] | null): boolean {
  return fetched !== null && !fetched.some((l) => l.id === libraryId);
}
