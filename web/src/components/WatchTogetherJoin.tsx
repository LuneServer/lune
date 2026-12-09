import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, Users } from 'lucide-react';
import { api, ApiError, type TogetherRoomResponse } from '../lib/api';

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function displayCode(code: string): string {
  return code.length > 3 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/**
 * Join a Watch Together room by code. Opened from an invite link (`/together/K7Q2MX`, which
 * joins straight away) or from the command palette (empty code).
 */
export function WatchTogetherJoin({
  initialCode,
  onJoined,
}: {
  initialCode?: string;
  onJoined: (res: TogetherRoomResponse) => void;
}) {
  const [code, setCode] = useState(() => normalizeCode(initialCode ?? ''));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const autoJoinedRef = useRef(false);
  const onJoinedRef = useRef(onJoined);
  onJoinedRef.current = onJoined;

  const join = async (value: string) => {
    const c = normalizeCode(value);
    if (c.length !== 6) {
      setErr('Room codes are 6 characters.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const res = await api.joinTogetherRoom(c);
      onJoinedRef.current(res);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Couldn’t join that room.');
      setBusy(false);
    }
  };

  useEffect(() => {
    if (autoJoinedRef.current) return;
    autoJoinedRef.current = true;
    if (normalizeCode(initialCode ?? '').length === 6) void join(initialCode ?? '');
    // Join once on arrival from an invite link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void join(code);
  }

  return (
    <div className="rounded-2xl bg-surface border border-tone/10 p-5 sm:p-6">
      <div className="flex items-center gap-3 mb-4">
        <div className="w-10 h-10 rounded-xl bg-tone/10 border border-tone/15 flex items-center justify-center text-ink">
          <Users className="w-5 h-5" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-ink">Join Watch Together</h2>
          <p className="text-xs text-ink-secondary">Enter the 6-character code from the host’s player.</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
        <input
          type="text"
          required
          autoFocus={!initialCode}
          autoComplete="off"
          spellCheck={false}
          aria-label="Room code"
          value={displayCode(code)}
          onChange={(e) => {
            setCode(normalizeCode(e.target.value));
            if (err) setErr('');
          }}
          placeholder="K7Q-2MX"
          className="flex-1 min-w-0 text-center tracking-[0.25em] font-semibold tabular-nums text-lg rounded-xl bg-canvas border border-hairline h-12 px-4 text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50"
        />
        <button
          type="submit"
          disabled={busy}
          className="sm:w-44 shrink-0 inline-flex items-center justify-center gap-2 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-sm h-12 px-5 transition-colors cursor-pointer"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
          {busy ? 'Joining…' : 'Join room'}
        </button>
      </form>

      {err && (
        <div className="mt-4 rounded-lg bg-danger/10 border border-danger/30 p-3 text-xs text-danger">{err}</div>
      )}
    </div>
  );
}
