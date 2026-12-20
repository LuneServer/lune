import { useRef, type ReactNode } from 'react';
import { ArrowLeft, Bookmark, History, Home, Inbox, Search, Server, Users } from 'lucide-react';
import { scanPercent } from '../../lib/api';
import { scheduleHoverPrefetch } from '../../lib/prefetch';
import { AppLink } from '../AppLink';
import { LuneMark } from '../LuneMark';
import { AccountMenu } from './AccountMenu';
import { NotificationsMenu } from './NotificationsMenu';
import { CONSOLE_SECTIONS, type ConsoleBadge } from '../console/sections';
import { CollectionsIcon, isApplePlatform, LibraryIcon, sortLibraries, type ShellNavProps, type ShellTarget } from './nav';

/**
 * Desktop/tablet navigation (md and up): a floating glass panel inset from the window edges, sticky
 * at full height. On Home the artwork tint shows through it; elsewhere it sits over the canvas. Icons only from md, icons and labels from lg.
 * Places you go (Home, My List, History, Watch Together, Collections) sit above the libraries; Console and the account sit at the foot.
 * While the Console is open (`consoleNav`), the main list is swapped for "Back to Lune" and the Console's sections.
 */
export function AppSidebar(props: ShellNavProps) {
  const {
    user,
    libraries,
    activeKey,
    canAccessRequests,
    collectionsEnabled,
    watchTogetherEnabled,
    watchTogetherInviteCount,
    hrefFor,
    onNavigate,
    onPrefetch,
    onOpenSearch,
    consoleNav,
  } = props;
  const shortcut = isApplePlatform() ? '⌘K' : 'Ctrl K';

  const link = (target: ShellTarget, key: string, icon: ReactNode, label: string, trailing?: ReactNode, dot?: ReactNode) => (
    <SidebarLink
      key={key}
      href={hrefFor(target)}
      onNavigate={() => onNavigate(target)}
      onPrefetch={onPrefetch ? () => onPrefetch(target) : undefined}
      active={activeKey === key}
      icon={icon}
      label={label}
      trailing={trailing}
      dot={dot}
    />
  );

  return (
    <aside className="hidden md:block sticky top-0 h-dvh shrink-0 z-40 w-[88px] lg:w-[256px] p-3">
      <div className="lune-glass lune-rail h-full flex flex-col gap-5 px-2.5 lg:px-3 py-4 rounded-[26px]">
      <AppLink
        href={hrefFor({ kind: 'home' })}
        onNavigate={() => onNavigate({ kind: 'home' })}
        className="flex items-center justify-center lg:justify-start gap-2.5 px-0 lg:px-2 py-1 shrink-0"
      >
        <LuneMark alt="Lune" className="w-7 h-7" />
        <span className="hidden lg:inline text-lg font-semibold tracking-tight text-ink">Lune</span>
      </AppLink>

      <button
        type="button"
        onClick={onOpenSearch}
        aria-label="Search"
        aria-keyshortcuts={isApplePlatform() ? 'Meta+K' : 'Control+K'}
        title={`Search (${shortcut})`}
        className="shrink-0 flex items-center justify-center lg:justify-start gap-2.5 h-10 px-0 lg:px-3 rounded-[12px] bg-tone/[0.06] border border-tone/[0.08] text-ink-secondary hover:text-ink hover:border-tone/20 transition-colors cursor-pointer"
      >
        <Search className="w-4 h-4" aria-hidden="true" />
        <span className="hidden lg:inline flex-1 text-left text-sm">Search</span>
        <kbd className="hidden lg:inline font-sans text-[11px] px-1.5 py-0.5 rounded-md border border-tone/12 text-ink-secondary">
          {shortcut}
        </kbd>
      </button>

      {consoleNav ? (
        <nav aria-label="Console" className="flex-1 min-h-0 flex flex-col gap-4 overflow-y-auto no-scrollbar -mx-1 px-1">
          {link({ kind: 'home' }, 'back', <ArrowLeft className="w-[18px] h-[18px]" aria-hidden="true" />, 'Back to Lune')}
          <div className="flex flex-col gap-0.5">
            <div className="hidden lg:block px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
              Console
            </div>
            <div className="lg:hidden mx-3 mb-1.5 border-t border-tone/[0.08]" aria-hidden="true" />
            {CONSOLE_SECTIONS.map((sec) => {
              const Icon = sec.icon;
              const badge = consoleNav.badges[sec.id];
              return (
                <SidebarLink
                  key={sec.id}
                  href={hrefFor({ kind: 'console', section: sec.id })}
                  onNavigate={() => onNavigate({ kind: 'console', section: sec.id })}
                  onPrefetch={onPrefetch ? () => onPrefetch({ kind: 'console', section: sec.id }) : undefined}
                  active={consoleNav.section === sec.id}
                  icon={<Icon className="w-[18px] h-[18px]" aria-hidden="true" />}
                  label={sec.label}
                  trailing={badge ? <SidebarBadge badge={badge} /> : undefined}
                  dot={
                    badge?.tone === 'warn' ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-warning" aria-label={`${badge.text} need attention`} />
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        </nav>
      ) : (
        <nav aria-label="Main" className="flex-1 min-h-0 flex flex-col gap-5 overflow-y-auto no-scrollbar -mx-1 px-1">
          <div className="flex flex-col gap-0.5">
            {link({ kind: 'home' }, 'home', <Home className="w-[18px] h-[18px]" aria-hidden="true" />, 'Home')}
            {link(
              { kind: 'mylist', tab: 'watchlist' },
              'mylist',
              <Bookmark className="w-[18px] h-[18px]" aria-hidden="true" />,
              'My List',
            )}
            {link({ kind: 'history' }, 'history', <History className="w-[18px] h-[18px]" aria-hidden="true" />, 'History')}
            {watchTogetherEnabled &&
              link(
                { kind: 'together' },
                'together',
                <Users className="w-[18px] h-[18px]" aria-hidden="true" />,
                'Watch Together',
                watchTogetherInviteCount > 0 ? (
                  <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-telemetry/18 text-telemetry text-[11px] font-semibold tabular-nums">
                    {watchTogetherInviteCount}
                  </span>
                ) : undefined,
                watchTogetherInviteCount > 0 ? (
                  <span
                    className="w-2 h-2 rounded-full bg-telemetry"
                    aria-label={`${watchTogetherInviteCount} pending Watch Together ${watchTogetherInviteCount === 1 ? 'invite' : 'invites'}`}
                  />
                ) : undefined,
              )}
            {collectionsEnabled &&
              link({ kind: 'collections' }, 'collections', <CollectionsIcon className="w-[18px] h-[18px]" />, 'Collections')}
          </div>

          {libraries.length > 0 && (
            <div className="flex flex-col gap-0.5">
              <div className="hidden lg:block px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                Libraries
              </div>
              <div className="lg:hidden mx-3 mb-1.5 border-t border-tone/[0.08]" aria-hidden="true" />
              {sortLibraries(libraries).map((lib) => {
                const scanning = lib.scan?.running ?? false;
                const pct = scanPercent(lib.scan);
                return link(
                  { kind: 'library', libraryId: lib.id },
                  `library:${lib.id}`,
                  <LibraryIcon kind={lib.kind} className="w-[18px] h-[18px]" />,
                  lib.name,
                  scanning ? (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-telemetry tabular-nums">
                      <span className="w-1.5 h-1.5 rounded-full bg-telemetry animate-pulse" aria-hidden="true" />
                      {pct === null ? 'Scanning' : `${pct}%`}
                    </span>
                  ) : undefined,
                  scanning ? <span className="w-1.5 h-1.5 rounded-full bg-telemetry" aria-label="Scanning" /> : undefined,
                );
              })}
            </div>
          )}

          {canAccessRequests && (
            <div className="flex flex-col gap-0.5">
              <div className="hidden lg:block px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-muted">
                Discover
              </div>
              <div className="lg:hidden mx-3 mb-1.5 border-t border-tone/[0.08]" aria-hidden="true" />
              {link({ kind: 'requests' }, 'requests', <Inbox className="w-[18px] h-[18px]" aria-hidden="true" />, 'Requests')}
            </div>
          )}
        </nav>
      )}

      <div className="shrink-0 flex flex-col gap-0.5 pt-3.5 border-t border-tone/[0.08]">
        {user.role === 'admin' &&
          !consoleNav &&
          link(
            { kind: 'console', section: 'overview' },
            'console',
            <Server className="w-[18px] h-[18px]" aria-hidden="true" />,
            'Console',
          )}
        <div className="mt-1.5 flex flex-col lg:flex-row lg:items-center gap-1">
          <div className="min-w-0 lg:flex-1 order-2 lg:order-1">
            <AccountMenu variant="rail" {...props} />
          </div>
          {props.notifications && (
            <div className="shrink-0 order-1 lg:order-2">
              <NotificationsMenu variant="rail" notifications={props.notifications} />
            </div>
          )}
        </div>
      </div>
      </div>
    </aside>
  );
}

function SidebarLink({
  href,
  onNavigate,
  onPrefetch,
  active,
  icon,
  label,
  trailing,
  dot,
}: {
  href: string;
  onNavigate: () => void;
  onPrefetch?: () => void;
  active: boolean;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
  /** Small status mark drawn on the icon when the label is hidden (md). */
  dot?: ReactNode;
}) {
  const cancelPrefetchRef = useRef<(() => void) | null>(null);
  const startPrefetch = () => {
    if (!onPrefetch || active) return;
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = scheduleHoverPrefetch(onPrefetch, 60);
  };
  const stopPrefetch = () => {
    cancelPrefetchRef.current?.();
    cancelPrefetchRef.current = null;
  };
  return (
    <AppLink
      href={href}
      onNavigate={() => {
        stopPrefetch();
        onNavigate();
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') startPrefetch();
      }}
      onPointerLeave={stopPrefetch}
      onFocus={startPrefetch}
      onBlur={stopPrefetch}
      aria-current={active ? 'page' : undefined}
      title={label}
      className={`flex items-center justify-center lg:justify-start gap-3 h-10 px-0 lg:px-3 rounded-[12px] text-sm transition-colors ${
        active ? 'bg-tone/[0.12] text-ink font-semibold' : 'text-ink-secondary hover:text-ink hover:bg-tone/[0.06]'
      }`}
    >
      {/* The current page's icon is drawn heavier, so the place reads at md where labels are hidden. */}
      <span className={`relative shrink-0 ${active ? '[&>svg]:stroke-[2.5]' : ''}`}>
        {icon}
        {dot && <span className="lg:hidden absolute -top-0.5 -right-1 flex">{dot}</span>}
      </span>
      <span className="sr-only lg:not-sr-only lg:truncate">{label}</span>
      {trailing && <span className="hidden lg:inline-flex ml-auto shrink-0">{trailing}</span>}
    </AppLink>
  );
}

function SidebarBadge({ badge }: { badge: ConsoleBadge }) {
  return (
    <span
      className={`px-1.5 py-0.5 rounded-full text-[11px] font-medium tabular-nums ${
        badge.tone === 'warn' ? 'bg-warning/15 text-warning' : 'text-ink-muted'
      }`}
    >
      {badge.text}
    </span>
  );
}
