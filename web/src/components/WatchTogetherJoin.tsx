import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { api, type TogetherRoomResponse } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';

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
      setErr(formatServerError(e, 'Couldn’t join that room. Try again.'));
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
    <section aria-label="Join a room with a code">
      <form onSubmit={handleSubmit} className="flex gap-2">
        <input
          type="text"
          required
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          aria-label="Room code"
          value={displayCode(code)}
          onChange={(e) => {
            setCode(normalizeCode(e.target.value));
            if (err) setErr('');
          }}
          placeholder="Room code"
          className={`flex-1 min-w-0 rounded-full bg-tone/[0.06] border border-tone/[0.12] focus:border-tone/40 h-12 px-5 text-base text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/50 transition-colors ${
            code ? 'font-semibold tracking-[0.12em] tabular-nums' : ''
          }`}
        />
        <button
          type="submit"
          disabled={busy}
          className="shrink-0 inline-flex items-center justify-center gap-2 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border border-tone/[0.1] disabled:opacity-55 text-ink font-semibold text-[15px] h-12 px-6 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/50"
        >
          {busy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
          {busy ? 'Joining…' : 'Join'}
        </button>
      </form>
      {err && (
        <p role="alert" className="mt-2.5 px-1 text-sm text-danger">
          {err}
        </p>
      )}
      <p className="mt-3 px-1 text-sm leading-relaxed text-ink-secondary">
        To start one yourself, open a film or an episode and choose Watch Together.
      </p>
    </section>
  );
}
