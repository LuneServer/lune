import { useSyncExternalStore } from 'react';
import {
  api,
  ApiError,
  type TogetherControlAction,
  type TogetherMember,
  type TogetherRoom,
  type TogetherRoomResponse,
} from './api';

/** Status this client reports for its own player. */
export type LocalTogetherStatus = 'loading' | 'ready' | 'buffering';

export type TogetherCloseReason = 'room_ended' | 'left' | 'removed' | 'replaced' | 'error';

const HEARTBEAT_INTERVAL_MS = 2_000;
/** Clock samples kept; the lowest-latency one wins (NTP-style). */
const CLOCK_SAMPLES = 8;

interface ClockSample {
  rttMs: number;
  offsetMs: number;
}

/**
 * One membership in a Watch Together room.
 *
 * Follows the room over SSE (`GET /api/v1/together/{id}/events`), reports this client's player
 * status every 2s (and at once when it changes), and estimates the offset between this device's
 * clock and the server's from heartbeat round trips so `expectedPositionMs()` lines every
 * participant up on the same timeline.
 *
 * Framework-agnostic; React components read it through `useTogetherRoom`.
 */
export class WatchTogetherSession {
  readonly roomId: string;
  readonly memberId: string;
  room: TogetherRoom;
  closedReason: TogetherCloseReason | null = null;

  private listeners = new Set<() => void>();
  private es: EventSource | null = null;
  private heartbeatTimer: number | null = null;
  private heartbeatInFlight = false;
  private heartbeatQueued = false;
  private samples: ClockSample[] = [];
  private offsetMs = 0;
  private local = { status: 'loading' as LocalTogetherStatus, positionMs: 0, epoch: 0, failed: false };
  private started = false;

  constructor(res: TogetherRoomResponse) {
    this.roomId = res.room.id;
    this.memberId = res.member_id;
    this.room = res.room;
    // Rough initial offset from the response; refined by heartbeats.
    this.offsetMs = res.room.server_time_ms - Date.now();
  }

  start() {
    if (this.started || this.closedReason) return;
    this.started = true;
    this.openStream();
    this.heartbeatTimer = window.setInterval(() => this.sendHeartbeat(), HEARTBEAT_INTERVAL_MS);
    this.sendHeartbeat();
  }

  /** Stops syncing without leaving the room (e.g. unmount). */
  stop() {
    this.started = false;
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  async leave() {
    this.stop();
    this.close('left');
    await api.removeTogetherMember(this.roomId, 'me').catch(() => {});
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Server-clock "now" in Unix ms. */
  serverNow(): number {
    return Date.now() + this.offsetMs;
  }

  /** Where the shared timeline is right now, in ms. */
  expectedPositionMs(now = this.serverNow()): number {
    return expectedPositionMs(this.room, now);
  }

  /** True during a synchronized start (room playing, shared anchor still in the future). */
  isCountingDown(now = this.serverNow()): boolean {
    return this.room.state === 'playing' && now < this.room.anchor_server_time_ms;
  }

  get me(): TogetherMember | undefined {
    return this.room.members.find((m) => m.id === this.memberId);
  }

  get isHost(): boolean {
    return this.room.host_member_id === this.memberId;
  }

  get canControl(): boolean {
    return this.room.control_mode === 'everyone' || this.isHost;
  }

  /** Records this client's player status; changes are sent immediately. `failed`: it has given up. */
  report(status: LocalTogetherStatus, positionMs: number, epoch: number, failed = false) {
    // -1 means "never synced to any epoch"; the server only accepts real epochs.
    epoch = Math.max(0, epoch);
    const changed = status !== this.local.status || epoch !== this.local.epoch || failed !== this.local.failed;
    this.local = { status, positionMs: Math.max(0, Math.round(positionMs)), epoch, failed };
    if (changed) this.sendHeartbeat();
  }

  async control(action: TogetherControlAction, extra?: { position_ms?: number; item_id?: string }) {
    const room = await api.controlTogetherRoom(this.roomId, { action, ...extra });
    this.applyRoom(room);
    return room;
  }

  /** Votes to start (or takes the vote back) while the room is in its lobby. */
  async setStartReady(ready: boolean) {
    await this.control(ready ? 'ready' : 'unready');
  }

  /** Host only: start without waiting for everyone's vote. */
  async startNow() {
    await this.control('start');
  }

  async invite(body: { usernames?: string[]; user_ids?: string[]; group_ids?: string[] }) {
    const res = await api.inviteToTogetherRoom(this.roomId, body);
    // The invitee list arrives over SSE; fetch it now so the UI doesn't lag behind the response.
    void this.resync();
    return res.results;
  }

  async updateSettings(body: { control_mode?: 'everyone' | 'host'; wait_for_all?: boolean; locked?: boolean }) {
    const room = await api.updateTogetherRoom(this.roomId, body);
    this.applyRoom(room);
  }

  async removeMember(memberId: string) {
    await api.removeTogetherMember(this.roomId, memberId);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private close(reason: TogetherCloseReason) {
    if (this.closedReason) return;
    this.closedReason = reason;
    this.stop();
    this.emit();
  }

  private applyRoom(room: TogetherRoom) {
    if (this.closedReason || room.id !== this.roomId) return;
    // Member-only changes keep the same seq, so accept equal seqs.
    if (room.seq < this.room.seq) return;
    this.room = room;
    this.emit();
  }

  private openStream() {
    if (this.es || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/v1/together/${encodeURIComponent(this.roomId)}/events`, {
      withCredentials: true,
    });
    es.addEventListener('together.state', (ev) => {
      try {
        this.applyRoom(JSON.parse((ev as MessageEvent<string>).data) as TogetherRoom);
      } catch {
        // Ignore malformed payloads.
      }
    });
    es.addEventListener('together.closed', (ev) => {
      let reason: TogetherCloseReason = 'room_ended';
      try {
        const parsed = JSON.parse((ev as MessageEvent<string>).data) as { reason?: string };
        if (parsed.reason === 'left' || parsed.reason === 'removed' || parsed.reason === 'replaced') {
          reason = parsed.reason;
        }
      } catch {
        // Default reason.
      }
      this.close(reason);
    });
    es.onerror = () => {
      // EventSource retries network drops itself. A refused stream (403/404) closes for good:
      // find out whether the room is gone.
      if (es.readyState === EventSource.CLOSED) {
        this.es = null;
        this.resync(true);
      }
    };
    this.es = es;
  }

  private async resync(reopen = false) {
    try {
      const res = await api.getTogetherRoom(this.roomId);
      this.applyRoom(res.room);
      if (reopen && this.started && !this.es) {
        window.setTimeout(() => {
          if (this.started && !this.es) this.openStream();
        }, 1_000);
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        this.close(err.status === 404 ? 'room_ended' : 'removed');
      }
    }
  }

  private async sendHeartbeat() {
    if (!this.started || this.closedReason) return;
    if (this.heartbeatInFlight) {
      this.heartbeatQueued = true;
      return;
    }
    this.heartbeatInFlight = true;
    const sentAt = performance.now();
    const sentWall = Date.now();
    try {
      const ack = await api.togetherHeartbeat(this.roomId, {
        status: this.local.status,
        position_ms: this.local.positionMs,
        epoch: this.local.epoch,
        playback_failed: this.local.failed,
      });
      const rttMs = performance.now() - sentAt;
      this.addClockSample({ rttMs, offsetMs: ack.server_time_ms - (sentWall + rttMs / 2) });
      if (ack.seq > this.room.seq) {
        // Missed an SSE update (reconnecting); fetch the snapshot.
        void this.resync();
      }
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        this.close(err.status === 404 ? 'room_ended' : 'removed');
      }
    } finally {
      this.heartbeatInFlight = false;
      if (this.heartbeatQueued) {
        this.heartbeatQueued = false;
        void this.sendHeartbeat();
      }
    }
  }

  private addClockSample(sample: ClockSample) {
    this.samples.push(sample);
    if (this.samples.length > CLOCK_SAMPLES) this.samples.shift();
    let best = this.samples[0];
    for (const s of this.samples) {
      if (s.rttMs < best.rttMs) best = s;
    }
    this.offsetMs = best.offsetMs;
  }
}

export function expectedPositionMs(room: TogetherRoom, serverNow: number): number {
  let pos = room.position_ms;
  if (room.state === 'playing' && serverNow > room.anchor_server_time_ms) {
    pos += serverNow - room.anchor_server_time_ms;
  }
  if (room.duration_ms && room.duration_ms > 0) pos = Math.min(pos, room.duration_ms);
  return Math.max(0, pos);
}

const noopSubscribe = () => () => {};

/** The session's latest room snapshot (null without a session). */
export function useTogetherRoom(session: WatchTogetherSession | null | undefined): TogetherRoom | null {
  return useSyncExternalStore(
    session ? session.subscribe : noopSubscribe,
    () => (session ? session.room : null),
  );
}

/** The session's close reason, re-rendering when it closes. */
export function useTogetherClosed(session: WatchTogetherSession | null | undefined): TogetherCloseReason | null {
  return useSyncExternalStore(
    session ? session.subscribe : noopSubscribe,
    () => (session ? session.closedReason : null),
  );
}

/** Members the lobby waits on to vote, and whether this member has. */
export function lobbyVotes(room: TogetherRoom): { voted: number; total: number } {
  const voters = room.members.filter((m) => m.can_watch && m.status !== 'away');
  return { voted: voters.filter((m) => m.start_ready).length, total: voters.length };
}

/** Members holding the room up while it waits. */
export function waitingOn(room: TogetherRoom): TogetherMember[] {
  return room.members.filter((m) => m.can_watch && !m.playback_failed && m.status !== 'ready' && m.status !== 'away');
}

export function formatTogetherCode(code: string): string {
  return code.length === 6 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/**
 * Invite link for a room. Uses the server's configured public URL when set, so a host browsing on
 * a LAN address still sends a link that works from outside.
 */
export function togetherJoinUrl(code: string, publicUrl?: string): string {
  const origin = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');
  return `${origin}/together/${encodeURIComponent(code)}`;
}
