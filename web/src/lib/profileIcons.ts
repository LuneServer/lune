export type ProfileIconId =
  | 'lunar_horizon'
  | 'crescent'
  | 'eclipse'
  | 'saturn'
  | 'aurora'
  | 'comet'
  | 'astronaut'
  | 'constellation'
  | 'cosmic_cat'
  | 'starlight_fox';

export const DEFAULT_PROFILE_ICON: ProfileIconId = 'lunar_horizon';

export interface ProfileIconOption {
  id: ProfileIconId;
  label: string;
}

/** Curated Lune celestial profile avatars matching `/public/profile-icons/<id>.jpg` and server `store.ValidAvatarIcons`. */
export const PROFILE_ICONS: readonly ProfileIconOption[] = [
  { id: 'lunar_horizon', label: 'Lunar Horizon' },
  { id: 'crescent', label: 'Crescent' },
  { id: 'eclipse', label: 'Eclipse' },
  { id: 'saturn', label: 'Saturn' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'comet', label: 'Comet' },
  { id: 'astronaut', label: 'Astronaut' },
  { id: 'constellation', label: 'Constellation' },
  { id: 'cosmic_cat', label: 'Cosmic Cat' },
  { id: 'starlight_fox', label: 'Starlight Fox' },
] as const;

const VALID_ICON_IDS = new Set<string>(PROFILE_ICONS.map((opt) => opt.id));

/** Resolves an avatar icon key to a valid `ProfileIconId`, falling back to `DEFAULT_PROFILE_ICON`. */
export function resolveProfileIcon(key?: string | null): ProfileIconId {
  const normalized = key?.trim().toLowerCase() ?? '';
  if (normalized && VALID_ICON_IDS.has(normalized)) {
    return normalized as ProfileIconId;
  }
  return DEFAULT_PROFILE_ICON;
}

/** Returns the static asset URL for a Lune celestial profile avatar. */
export function profileIconSrc(key?: string | null): string {
  return `/profile-icons/${resolveProfileIcon(key)}.jpg`;
}

/** Maximum avatar image upload size (2 MiB, matching server `auth.MaxAvatarBytes`). */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const ACCEPTED_AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
