import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { api, ApiError, scanPercent, type Library } from '../../lib/api';
import { formatServerError } from '../../lib/errorMessage';
import { firstLibraryName, kindFromFolder, type FirstFolderKind } from '../../lib/firstFolder';
import { MediaFolderInput } from '../console/MediaFolderInput';
import { FORM_LINK, FORM_SECONDARY, FormError } from '../FormField';

const KINDS: { id: FirstFolderKind; label: string }[] = [
  { id: 'movies', label: 'Movies' },
  { id: 'shows', label: 'TV shows' },
  { id: 'anime', label: 'Anime' },
  { id: 'other', label: 'Something else' },
];

interface Props {
  isAdmin: boolean;
  /** Libraries or their contents changed: reload Home. */
  onChanged: () => void;
  onOpenConsole: () => void;
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[560px] pt-[12vh] sm:pt-[17vh]">
      <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-[1.05] text-ink text-balance">{title}</h1>
      {children}
    </div>
  );
}

const INTRO = 'mt-3 text-base sm:text-[17px] leading-normal text-ink-secondary';

/**
 * Home when this person has no libraries. An admin of a new server picks the first folder here;
 * anyone else is told who to ask. The empty list is checked first, because a failed request looks
 * the same to Home as a server with nothing on it.
 */
export function HomeStart({ isAdmin, onChanged, onOpenConsole }: Props) {
  const [state, setState] = useState<'checking' | 'empty' | 'failed'>('checking');
  const [attempt, setAttempt] = useState(0);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  useEffect(() => {
    let cancelled = false;
    setState('checking');
    api
      .listLibraries()
      .then((res) => {
        if (cancelled) return;
        if (res.libraries.length > 0) onChangedRef.current();
        else setState('empty');
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  if (state === 'checking') return <div className="min-h-[60vh]" aria-busy="true" />;
  if (state === 'failed') {
    return (
      <Message title="Couldn’t load your libraries">
        <p className={INTRO}>Something went wrong. Check your connection and try again.</p>
        <button type="button" onClick={() => setAttempt((n) => n + 1)} className={`${FORM_SECONDARY} mt-6`}>
          Try again
        </button>
      </Message>
    );
  }
  if (!isAdmin) {
    return (
      <Message title="Nothing to watch yet">
        <p className={INTRO}>
          No films or shows have been shared with you. Ask the person who runs this server to add some or give you access.
        </p>
      </Message>
    );
  }
  return <FirstFolderForm onChanged={onChanged} onOpenConsole={onOpenConsole} />;
}

function FirstFolderForm({ onChanged, onOpenConsole }: Omit<Props, 'isAdmin'>) {
  const [kind, setKind] = useState<FirstFolderKind>('movies');
  const kindChosen = useRef(false);
  const [path, setPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function choose(next: FirstFolderKind) {
    kindChosen.current = true;
    setKind(next);
  }

  function onKindKey(e: ReactKeyboardEvent<HTMLButtonElement>, index: number) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = (index + step + KINDS.length) % KINDS.length;
    choose(KINDS[next].id);
    e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const folder = path.trim();
    if (saving || !folder) return;
    setSaving(true);
    setError('');
    let library: Library;
    try {
      library = await api.createLibrary({
        name: firstLibraryName(kind, folder),
        kind,
        root_path: folder,
        paths: [folder],
      });
    } catch (err) {
      setError(formatServerError(err, 'Couldn’t add this folder. Check the path and try again.'));
      setSaving(false);
      return;
    }
    // The folder is added even if the first look through it can't start; the server looks again by itself.
    await api.scanLibrary(library.id, false, false).catch((err) => {
      if (!(err instanceof ApiError)) console.warn('Could not start the first scan', err);
    });
    onChanged();
  }

  return (
    <Message title="Where are your films and shows?">
      <p className={INTRO}>
        Point Lune at a folder and it will find the posters and details. You can add more later.
      </p>
      <form onSubmit={handleSubmit} className="mt-7">
        <div
          role="radiogroup"
          aria-label="What’s in the folder"
          className="grid grid-cols-2 gap-1 rounded-3xl sm:inline-flex sm:rounded-full bg-tone/[0.06] border border-tone/10 p-1"
        >
          {KINDS.map((k, i) => (
            <button
              key={k.id}
              type="button"
              role="radio"
              aria-checked={kind === k.id}
              tabIndex={kind === k.id ? 0 : -1}
              onClick={() => choose(k.id)}
              onKeyDown={(e) => onKindKey(e, i)}
              className={`min-h-11 sm:min-h-9 pointer-coarse:min-h-11 px-3.5 rounded-full text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                kind === k.id ? 'bg-accent text-on-accent font-semibold' : 'font-medium text-ink-secondary hover:text-ink'
              }`}
            >
              {k.label}
            </button>
          ))}
        </div>
        <MediaFolderInput
          value={path}
          onChange={setPath}
          onPick={(folder) => {
            setPath(folder.path);
            const guess = kindFromFolder(folder.path);
            if (guess && !kindChosen.current) setKind(guess);
          }}
          placeholderLeaf={kind === 'other' ? 'videos' : kind}
          refreshKey=""
          ariaLabel="Folder on the server"
          className="mt-3.5 [&_input]:h-[52px] [&_input]:text-base"
        />
        <FormError className="mt-3.5">{error}</FormError>
        <div className="mt-5 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5">
          <button
            type="submit"
            aria-disabled={saving || undefined}
            className="shrink-0 inline-flex items-center justify-center h-12 px-6 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-[15px] font-semibold transition-colors cursor-pointer aria-disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            {saving ? 'Adding…' : 'Add folder'}
          </button>
          <p className="text-sm text-ink-secondary">You can watch as soon as the first ones appear.</p>
        </div>
      </form>
      <p className="mt-8 text-sm text-ink-secondary">
        Music, or several folders in one library?{' '}
        <button type="button" onClick={onOpenConsole} className={`${FORM_LINK} -mx-1! px-1!`}>
          Set it up in the Console
        </button>
      </p>
    </Message>
  );
}

function titleCount(libraries: Library[]): number {
  return libraries.reduce((sum, l) => sum + l.item_count, 0);
}

/** Home while the first folders are being looked through, and when nothing in them could be played. */
export function HomeFilling({ libraries, isAdmin, onChanged, onOpenConsole }: Props & { libraries: Library[] }) {
  const [latest, setLatest] = useState(libraries);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  // Reload Home only when the number of titles moves, so a Home that stays empty isn't refetched forever.
  const knownTitles = useRef(titleCount(libraries));

  useEffect(() => setLatest(libraries), [libraries]);

  // Live updates normally bring the first titles in; this also covers a dropped connection.
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const check = async () => {
      const res = await api.listLibraries().catch(() => null);
      if (stopped) return;
      if (res) {
        setLatest(res.libraries);
        const titles = titleCount(res.libraries);
        if (titles !== knownTitles.current) {
          knownTitles.current = titles;
          onChangedRef.current();
        }
      }
      const busy = !res || res.libraries.some((l) => l.scan?.running);
      timer = window.setTimeout(check, busy ? 4000 : 30_000);
    };
    timer = window.setTimeout(check, 1500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  const running = latest.find((l) => l.scan?.running);
  const names = latest.map((l) => l.name).join(', ');
  if (running) {
    const pct = scanPercent(running.scan);
    return (
      <Message title={`Looking through ${running.name}`}>
        <p className={INTRO}>Posters and details appear here as Lune finds them. You can leave this page and come back.</p>
        <p role="status" className="mt-6 flex items-center gap-2.5 text-[15px] text-ink">
          <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
          <span className="tabular-nums">
            {running.scan.total ? `${running.scan.scanned} of ${running.scan.total} files checked` : 'Looking for new titles…'}
          </span>
        </p>
        {/* No total yet, or one this person isn't told: a bar would sit at nothing. */}
        {pct !== null && (
          <div className="mt-3 h-1 rounded-full bg-tone/10 overflow-hidden" aria-hidden="true">
            <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
        )}
      </Message>
    );
  }
  if (titleCount(latest) > 0) {
    return (
      <Message title="Nothing to show here">
        <p className={INTRO}>There are titles on this server, but none that this page can show you. Try loading it again.</p>
        <button type="button" onClick={onChanged} className={`${FORM_SECONDARY} mt-6`}>
          Try again
        </button>
      </Message>
    );
  }
  return (
    <Message title="Nothing to watch yet">
      <p className={INTRO}>
        {isAdmin
          ? `Lune didn’t find any videos in ${names}. Check the folder has films or shows in it. Lune picks up new files by itself.`
          : 'Films and shows appear here when they’re added to this server.'}
      </p>
      {isAdmin && (
        <button type="button" onClick={onOpenConsole} className={`${FORM_SECONDARY} mt-6`}>
          Open Libraries
        </button>
      )}
    </Message>
  );
}
