import { Clapperboard, Flower2, FolderOpen, GalleryVerticalEnd, Music, Tv } from 'lucide-react';
import type { Library, TogetherInvite, User, UserNotification } from '../../lib/api';
import type { ConsoleBadges, ConsoleSection } from '../console/sections';

/** Destinations the app shell (sidebar, phone tab bar, command palette) can open. A subset of App's `View`. */
export type ShellTarget =
  | { kind: 'home' }
  | { kind: 'mylist'; tab: 'watchlist' | 'favorites' }
  | { kind: 'collections' }
  | { kind: 'requests' }
  | { kind: 'history' }
  | { kind: 'library'; libraryId: string }
  | { kind: 'together' }
  | { kind: 'pair' }
  | { kind: 'console'; section: ConsoleSection };

/**
 * Which shell entry is highlighted: `home`, `mylist`, `collections`, `requests`, `pair`, `console`,
 * `library:<id>` (also while viewing a series/item of that library), or '' for none.
 */
export type ShellActiveKey = string;

export interface ShellNotificationsProps {
  items: UserNotification[];
  unreadCount: number;
  togetherInvites: TogetherInvite[];
  loading?: boolean;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onDismiss: (id: string) => void;
  onClearAll: () => void;
  onNavigatePath: (path: string) => void;
  onAcceptTogetherInvite: (invite: TogetherInvite) => Promise<void>;
  onDeclineTogetherInvite: (invite: TogetherInvite) => Promise<void>;
}

export interface ShellNavProps {
  user: User;
  libraries: Library[];
  librariesLoaded?: boolean;
  activeKey: ShellActiveKey;
  canAccessRequests: boolean;
  collectionsEnabled: boolean;
  watchTogetherEnabled: boolean;
  watchTogetherInviteCount: number;
  /** Omitted when the user has disabled in-app notifications in Settings. */
  notifications?: ShellNotificationsProps;
  hrefFor: (target: ShellTarget) => string;
  onNavigate: (target: ShellTarget) => void;
  onPrefetch?: (target: ShellTarget) => void;
  onOpenSearch: () => void;
  onOpenPreferences: () => void;
  onOpenProfileSwitcher: () => void;
  onSignOut: () => void;
  /** Set while the Console is open: the sidebar then lists its sections instead of the libraries. */
  consoleNav?: { section: ConsoleSection; badges: ConsoleBadges };
}

export function LibraryIcon({ kind, className = 'w-3.5 h-3.5' }: { kind: Library['kind']; className?: string }) {
  switch (kind) {
    case 'movies':
      return <Clapperboard className={className} aria-hidden="true" />;
    case 'shows':
      return <Tv className={className} aria-hidden="true" />;
    case 'anime':
      return <Flower2 className={className} aria-hidden="true" />;
    case 'music':
      return <Music className={className} aria-hidden="true" />;
    default:
      return <FolderOpen className={className} aria-hidden="true" />;
  }
}

/** Collections: titles grouped across libraries, drawn as a stack of cards. */
export function CollectionsIcon({ className = 'w-3.5 h-3.5' }: { className?: string }) {
  return <GalleryVerticalEnd className={className} aria-hidden="true" />;
}

const LIBRARY_KIND_RANK: Record<string, number> = { movies: 0, shows: 1, anime: 2, music: 3 };

/** Libraries in the order people reach for them: films, TV, anime, music, then anything else; by name within a kind. */
export function sortLibraries(libraries: Library[]): Library[] {
  return [...libraries].sort(
    (a, b) =>
      (LIBRARY_KIND_RANK[a.kind] ?? 9) - (LIBRARY_KIND_RANK[b.kind] ?? 9) || a.name.localeCompare(b.name),
  );
}

/** True on Apple platforms, where the palette shortcut is shown as ⌘K instead of Ctrl K. */
export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function userInitial(user: User): string {
  const source = (user.display_name || user.username || '?').trim();
  return (source[0] ?? '?').toUpperCase();
}
