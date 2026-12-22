import type { TogetherRoom } from './api';
import { formatEpisodeCode, isDuplicateEpisodeTitle, type EpisodeNumbers } from './episodeFormat.ts';

type LobbyMember = Pick<
  TogetherRoom['members'][number],
  'id' | 'display_name' | 'can_watch' | 'status' | 'start_ready' | 'playback_failed'
>;

/** "Sam", "Sam and Jo", "Sam, Jo and 2 others". */
export function formatNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} others`;
}

/** The word under someone's name in the lobby; empty while they simply haven't pressed "I'm ready". */
export function lobbyMemberStatus(m: Omit<LobbyMember, 'id' | 'display_name'>): string {
  if (!m.can_watch) return 'Can’t watch';
  if (m.status === 'away') return 'Away';
  if (m.playback_failed) return 'Can’t play';
  return m.start_ready ? 'Ready' : '';
}

/** The one line under the lobby's button: what happens next, and who it's waiting for. */
export function lobbyLine(
  members: readonly LobbyMember[],
  invitedNames: string[],
  myId: string,
  isHost = false,
): string {
  const me = members.find((m) => m.id === myId);
  if (me && !me.can_watch) return 'Your profile can’t watch this title. The others can start without you.';
  const others = members.filter((m) => m.id !== myId && m.can_watch && m.status !== 'away' && !m.start_ready);
  const failed = others.filter((m) => m.playback_failed).map((m) => m.display_name);
  if (failed.length > 0) {
    return `The video won’t play for ${formatNames(failed)}. ${isHost ? 'You' : 'The host'} can start without them.`;
  }
  const pending = others.map((m) => m.display_name);
  if (me?.start_ready) return pending.length > 0 ? `Waiting for ${formatNames(pending)}.` : 'Starting…';
  if (members.length > 1) return 'It starts when everyone is ready.';
  if (invitedNames.length > 0) {
    return `${formatNames(invitedNames)} ${invitedNames.length === 1 ? 'hasn’t' : 'haven’t'} joined yet. It starts as soon as you’re ready.`;
  }
  return 'It’s just you so far. Invite someone to watch with you.';
}

interface LobbyTitleItem extends EpisodeNumbers {
  title: string;
  series_title?: string;
  year?: number;
}

/** What the lobby is about to play: the episode's name with "Silo S1 E2" under it, or a film and its year. */
export function lobbyTitle(item: LobbyTitleItem | null | undefined): { title: string; detail: string } {
  if (!item) return { title: '', detail: '' };
  if (!item.series_title) return { title: item.title, detail: item.year ? String(item.year) : '' };
  const code = formatEpisodeCode(item);
  if (!item.title || isDuplicateEpisodeTitle(item.title, code)) return { title: item.series_title, detail: code };
  return { title: item.title, detail: [item.series_title, code].filter(Boolean).join(' ') };
}
