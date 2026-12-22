/** The parts of Home that couldn't be loaded; `shelves` holds library ids. */
export interface HomeFailed {
  upNext: boolean;
  watchlist: boolean;
  shelves: string[];
}

export const HOME_OK: HomeFailed = { upNext: false, watchlist: false, shelves: [] };

/** Whether nothing on Home could be loaded, so it is said once instead of row by row. */
export function allOfHomeFailed(
  failed: HomeFailed,
  home: { libraries: number; librariesFailed: boolean; shelves: number; hasTitles: boolean },
): boolean {
  if (home.hasTitles || !failed.upNext || !failed.watchlist) return false;
  // Without the list of libraries there are no shelves to fail.
  return home.libraries > 0 ? failed.shelves.length === home.shelves : home.librariesFailed;
}
