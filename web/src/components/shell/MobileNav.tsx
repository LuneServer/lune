import { useState, type ReactNode } from 'react';
import { ArrowLeft, Bookmark, History, Home, Inbox, LayoutGrid, Search, Users } from 'lucide-react';
import { scanPercent } from '../../lib/api';
import { usePictureUnderHeader } from '../../lib/heroHeader';
import { backName } from '../../lib/titleBack';
import { AppLink } from '../AppLink';
import { LuneMark } from '../LuneMark';
import { AccountMenu } from './AccountMenu';
import { NavSheet, NavSheetRow } from './NavSheet';
import { NotificationsMenu } from './NotificationsMenu';
import { CollectionsIcon, LibraryIcon, sortLibraries, type ShellNavProps, type ShellTarget } from './nav';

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

/** Phone tab bar (below md): a floating glass pill with Home, Browse (sheet), Search (palette), My List. */
export function MobileTabBar(props: ShellNavProps) {
  const { activeKey, watchTogetherEnabled, watchTogetherInviteCount, hrefFor, onNavigate, onOpenSearch } = props;
  const [browseOpen, setBrowseOpen] = useState(false);
  const browseActive =
    activeKey.startsWith('library:') || ['collections', 'history', 'together', 'requests'].includes(activeKey);
  const invites = watchTogetherEnabled ? watchTogetherInviteCount : 0;

  return (
    <>
      <nav
        aria-label="Main"
        className="lune-glass lune-tab-bar md:hidden fixed inset-x-4 bottom-[calc(0.625rem+env(safe-area-inset-bottom))] z-40 grid grid-cols-4 h-16 p-1.5 rounded-full"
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
          aria-expanded={browseOpen}
          // The page itself is marked inside the sheet; here it is only somewhere under Browse.
          aria-current={browseActive ? 'true' : undefined}
          onClick={() => setBrowseOpen(true)}
          className={`${tabClass(browseActive)} cursor-pointer`}
        >
          <span className="relative">
            <LayoutGrid className="w-[22px] h-[22px]" aria-hidden="true" />
            {invites > 0 && (
              <span aria-hidden="true" className="absolute -top-0.5 -right-1.5 w-2 h-2 rounded-full bg-telemetry" />
            )}
          </span>
          Browse
          {invites > 0 && (
            <span className="sr-only">
              , {invites} Watch Together {invites === 1 ? 'invitation' : 'invitations'}
            </span>
          )}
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
      {browseOpen && <BrowseSheet {...props} onClose={() => setBrowseOpen(false)} />}
    </>
  );
}

function tabClass(active: boolean): string {
  return `flex flex-col items-center justify-center gap-0.5 rounded-full text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
    active ? 'bg-tone/[0.12] text-ink font-semibold' : 'text-ink/70 font-medium hover:text-ink'
  }`;
}

/** Everywhere that isn't a tab: the libraries and Collections, then History, Watch Together and Requests. */
function BrowseSheet({
  libraries,
  librariesLoaded = true,
  activeKey,
  canAccessRequests,
  collectionsEnabled,
  watchTogetherEnabled,
  watchTogetherInviteCount,
  hrefFor,
  onNavigate,
  onClose,
}: ShellNavProps & { onClose: () => void }) {
  const row = (target: ShellTarget, key: string, icon: ReactNode, label: string, trailing?: ReactNode) => (
    <NavSheetRow
      key={key}
      href={hrefFor(target)}
      onNavigate={() => {
        onClose();
        onNavigate(target);
      }}
      active={activeKey === key}
      icon={icon}
      label={label}
      trailing={trailing}
    />
  );

  return (
    <NavSheet title="Browse" onClose={onClose}>
      <div className="flex flex-col gap-0.5">
        {sortLibraries(libraries).map((lib) => {
          const pct = scanPercent(lib.scan);
          return row(
            { kind: 'library', libraryId: lib.id },
            `library:${lib.id}`,
            <LibraryIcon kind={lib.kind} className="w-5 h-5" />,
            lib.name,
            lib.scan?.running ? (
              <span className="text-xs text-telemetry tabular-nums">{pct === null ? 'Scanning' : `Scanning ${pct}%`}</span>
            ) : undefined,
          );
        })}
        {librariesLoaded && libraries.length === 0 && (
          <p className="px-3 py-3 text-sm text-ink-secondary">No libraries you can open yet.</p>
        )}
        {!librariesLoaded && libraries.length === 0 && (
          <div aria-busy="true" className="px-3 py-3 space-y-2.5 animate-pulse">
            <div className="h-4 w-32 rounded-full bg-tone/[0.08]" />
            <div className="h-4 w-28 rounded-full bg-tone/[0.06]" />
          </div>
        )}
        {collectionsEnabled &&
          row({ kind: 'collections' }, 'collections', <CollectionsIcon className="w-5 h-5" />, 'Collections')}
        <div className="mx-3 my-2 border-t border-tone/[0.08]" aria-hidden="true" />
        {row({ kind: 'history' }, 'history', <History className="w-5 h-5" aria-hidden="true" />, 'History')}
        {watchTogetherEnabled &&
          row(
            { kind: 'together' },
            'together',
            <Users className="w-5 h-5" aria-hidden="true" />,
            'Watch Together',
            watchTogetherInviteCount > 0 ? (
              <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-telemetry/18 text-telemetry text-[11px] font-semibold tabular-nums">
                {watchTogetherInviteCount}
                <span className="sr-only"> {watchTogetherInviteCount === 1 ? 'invitation' : 'invitations'}</span>
              </span>
            ) : undefined,
          )}
        {canAccessRequests &&
          row({ kind: 'requests' }, 'requests', <Inbox className="w-5 h-5" aria-hidden="true" />, 'Requests')}
      </div>
    </NavSheet>
  );
}
