import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { api, ApiError, type TogetherRoomResponse } from '../lib/api';

function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function displayCode(code: string): string {
  return code.length > 3 ? `${code.slice(0, 3)}-${code.slice(3)}` : code;
}

/**
 * Join a Watch Together room by code. Opened from an invite link (`/together/K7Q2MX`, which
 * joins straight away) or from the sidebar / command palette (empty code).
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
    <section
      aria-labelledby="wt-join"
      className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6"
    >
      <h2 id="wt-join" className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
        Join a room
      </h2>
      <p className="mt-1 text-sm text-ink-secondary">
        Enter the 6-character code from the host’s player.
      </p>

      <form onSubmit={handleSubmit} className="mt-5 flex flex-col sm:flex-row gap-3">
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
          className="w-full sm:flex-1 sm:min-w-0 text-center tracking-[0.25em] font-semibold tabular-nums text-lg rounded-[14px] bg-tone/[0.06] border border-tone/[0.12] focus:border-tone/40 h-12 px-4 text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 transition-colors"
        />
        <button
          type="submit"
          disabled={busy}
          className="sm:w-40 shrink-0 inline-flex items-center justify-center gap-2 rounded-full bg-ink hover:opacity-90 disabled:opacity-55 text-canvas font-semibold text-[15px] h-12 px-6 transition-opacity cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
          {busy ? 'Joining…' : 'Join room'}
        </button>
      </form>

      {err && (
        <div role="alert" className="mt-4 rounded-xl bg-danger/10 border border-danger/25 px-3.5 py-2.5 text-sm text-danger">
          {err}
        </div>
      )}
    </section>
  );
}
