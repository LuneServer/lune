import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Bookmark, Home, Inbox, LayoutGrid, Search, X } from 'lucide-react';
import { scanPercent } from '../../lib/api';
import { usePictureUnderHeader } from '../../lib/heroHeader';
import { backName } from '../../lib/titleBack';
import { useDialogFocus } from '../../lib/useDialogFocus';
import { AppLink } from '../AppLink';
import { LuneMark } from '../LuneMark';
import { AccountMenu } from './AccountMenu';
import { NotificationsMenu } from './NotificationsMenu';
import { CollectionsIcon, LibraryIcon, sortLibraries, type ShellNavProps } from './nav';

/** Room the floating phone tab bar takes (pill, gap below it, home-indicator inset); content pads by this much. */
export const MOBILE_TAB_BAR_PADDING = 'pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-0';

/**
 * Phone top bar (below md): logo and the account menu. Navigation lives in the tab bar. On title pages
 * Back takes the logo's place, and the bar is clear while the title's picture is behind it.
 */
export function MobileTopBar({ back, ...props }: ShellNavProps & { back?: { label: string; onBack: () => void } }) {
  const { hrefFor, onNavigate } = props;
  const overPicture = usePictureUnderHeader();
  return (
    <header
      data-theme={overPicture ? 'dark' : undefined}
      className={`md:hidden sticky top-0 z-40 h-14 flex items-center justify-between px-4 transition-colors duration-200 ${
        overPicture ? '[&_button]:text-white' : 'bg-canvas/60 backdrop-blur-2xl backdrop-saturate-150'
      }`}
    >
      {back ? (
        <button
          type="button"
          onClick={back.onBack}
          aria-label={backName(back.label)}
          title={back.label}
          className={`grid place-items-center w-11 h-11 rounded-full text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
            overPicture ? 'lune-glass' : '-ml-2.5'
          }`}
        >
          <ArrowLeft className="w-5 h-5" aria-hidden="true" />
        </button>
      ) : (
        <AppLink
          href={hrefFor({ kind: 'home' })}
          onNavigate={() => onNavigate({ kind: 'home' })}
          className="flex items-center gap-2"
        >
          <LuneMark alt="Lune" className="w-6 h-6" />
          <span className="text-[17px] font-semibold tracking-tight text-ink">Lune</span>
        </AppLink>
      )}
      <div className="flex items-center gap-1">
        {props.notifications && <NotificationsMenu variant="topbar" notifications={props.notifications} />}
        <AccountMenu variant="avatar" {...props} />
      </div>
    </header>
  );
}

/** Phone tab bar (below md): a floating glass pill with Home, Libraries (sheet), Search (palette), My List. */
export function MobileTabBar(props: ShellNavProps) {
  const { activeKey, hrefFor, onNavigate, onOpenSearch } = props;
  const [librariesOpen, setLibrariesOpen] = useState(false);
  const librariesActive =
    activeKey.startsWith('library:') || activeKey === 'requests' || activeKey === 'collections';

  return (
    <>
      <nav
        aria-label="Main"
        className="lune-glass lune-rail md:hidden fixed inset-x-4 bottom-[calc(0.625rem+env(safe-area-inset-bottom))] z-40 grid grid-cols-4 h-16 p-1.5 rounded-full"
      >
        <AppLink
          href={hrefFor({ kind: 'home' })}
          onNavigate={() => onNavigate({ kind: 'home' })}
          aria-current={activeKey === 'home' ? 'page' : undefined}
          className={tabClass(activeKey === 'home')}
        >
          <Home className="w-[22px] h-[22px]" aria-hidden="true" />
          Home
        </AppLink>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={librariesOpen}
          onClick={() => setLibrariesOpen(true)}
          className={`${tabClass(librariesActive)} cursor-pointer`}
        >
          <LayoutGrid className="w-[22px] h-[22px]" aria-hidden="true" />
          Libraries
        </button>
        <button
          type="button"
          onClick={onOpenSearch}
          aria-current={activeKey === 'search' ? 'page' : undefined}
          className={`${tabClass(activeKey === 'search')} cursor-pointer`}
        >
          <Search className="w-[22px] h-[22px]" aria-hidden="true" />
          Search
        </button>
        <AppLink
          href={hrefFor({ kind: 'mylist', tab: 'watchlist' })}
          onNavigate={() => onNavigate({ kind: 'mylist', tab: 'watchlist' })}
          aria-current={activeKey === 'mylist' ? 'page' : undefined}
          className={tabClass(activeKey === 'mylist')}
        >
          <Bookmark className="w-[22px] h-[22px]" aria-hidden="true" />
          My List
        </AppLink>
      </nav>
      {librariesOpen && <LibrariesSheet {...props} onClose={() => setLibrariesOpen(false)} />}
    </>
  );
}

function tabClass(active: boolean): string {
  return `flex flex-col items-center justify-center gap-0.5 rounded-full text-[11px] transition-colors ${
    active ? 'bg-tone/[0.12] text-ink font-semibold' : 'text-ink-secondary font-medium hover:text-ink'
  }`;
}

function LibrariesSheet({
  libraries,
  librariesLoaded = true,
  activeKey,
  canAccessRequests,
  collectionsEnabled,
  hrefFor,
  onNavigate,
  onClose,
}: ShellNavProps & { onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocus(panelRef, { onClose });

  const row = (key: string, href: string, go: () => void, icon: ReactNode, label: string, trailing?: ReactNode) => (
    <AppLink
      key={key}
      href={href}
      onNavigate={() => {
        onClose();
        go();
      }}
      aria-current={activeKey === key ? 'page' : undefined}
      className={`flex items-center gap-3.5 h-12 px-3 rounded-xl text-[15px] transition-colors ${
        activeKey === key ? 'bg-tone/[0.09] text-ink font-semibold' : 'text-ink hover:bg-tone/[0.06]'
      }`}
    >
      <span className="text-ink-secondary">{icon}</span>
      <span className="truncate">{label}</span>
      {trailing && <span className="ml-auto shrink-0">{trailing}</span>}
    </AppLink>
  );

  return (
    <div className="md:hidden fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/50" aria-hidden="true" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Libraries"
        className="absolute inset-x-0 bottom-0 max-h-[80dvh] overflow-y-auto rounded-t-3xl bg-surface border-t border-tone/12 shadow-2xl px-3 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] focus:outline-none"
      >
        <div className="flex items-center justify-between px-3 pb-2">
          <h2 className="text-[17px] font-semibold text-ink">Libraries</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2 grid place-items-center rounded-full text-ink-secondary hover:text-ink cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-col gap-0.5">
          {sortLibraries(libraries).map((lib) => {
            const pct = scanPercent(lib.scan);
            return row(
              `library:${lib.id}`,
              hrefFor({ kind: 'library', libraryId: lib.id }),
              () => onNavigate({ kind: 'library', libraryId: lib.id }),
              <LibraryIcon kind={lib.kind} className="w-5 h-5" />,
              lib.name,
              lib.scan?.running ? (
                <span className="text-xs text-telemetry tabular-nums">{pct === null ? 'Scanning' : `Scanning ${pct}%`}</span>
              ) : undefined,
            );
          })}
          {collectionsEnabled &&
            row(
              'collections',
              hrefFor({ kind: 'collections' }),
              () => onNavigate({ kind: 'collections' }),
              <CollectionsIcon className="w-5 h-5" />,
              'Collections',
            )}
          {librariesLoaded && libraries.length === 0 && !collectionsEnabled && (
            <p className="px-3 py-4 text-sm text-ink-secondary">No libraries you can open yet.</p>
          )}
          {!librariesLoaded && libraries.length === 0 && (
            <div aria-busy="true" className="px-3 py-3 space-y-2.5 animate-pulse">
              <div className="h-4 w-32 rounded-full bg-tone/[0.08]" />
              <div className="h-4 w-28 rounded-full bg-tone/[0.06]" />
            </div>
          )}
          {canAccessRequests && (
            <>
              <div className="mx-3 my-2 border-t border-tone/[0.08]" aria-hidden="true" />
              <div className="px-3 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                Discover
              </div>
              {row(
                'requests',
                hrefFor({ kind: 'requests' }),
                () => onNavigate({ kind: 'requests' }),
                <Inbox className="w-5 h-5" aria-hidden="true" />,
                'Requests',
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
