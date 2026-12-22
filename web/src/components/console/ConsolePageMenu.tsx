import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { NavSheet, NavSheetRow } from '../shell/NavSheet';
import { CONSOLE_GROUPS, CONSOLE_SECTIONS, type ConsoleBadge, type ConsoleBadges, type ConsoleSection } from './sections';

function CountBadge({ badge }: { badge: ConsoleBadge }) {
  return (
    <span
      className={`inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full text-xs font-medium tabular-nums ${
        badge.tone === 'warn' ? 'bg-warning/15 text-warning' : 'text-ink-secondary'
      }`}
    >
      {badge.text}
    </span>
  );
}

/** Phones (below md): one button with the page's name, which opens the Console's pages in their groups. */
export function ConsolePageMenu({
  section,
  badges,
  hrefFor,
  onSectionChange,
}: {
  section: ConsoleSection;
  badges: ConsoleBadges;
  hrefFor: (section: ConsoleSection) => string;
  onSectionChange: (section: ConsoleSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = CONSOLE_SECTIONS.find((s) => s.id === section) ?? CONSOLE_SECTIONS[0];
  const Icon = current.icon;
  const badge = badges[current.id];
  // The other pages' counts are inside the sheet, so say here when one of them needs a look.
  const elsewhere = CONSOLE_SECTIONS.some((s) => s.id !== section && badges[s.id]?.tone === 'warn');

  return (
    <div className="md:hidden">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2.5 max-w-full h-11 pl-4 pr-3.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.12] text-[15px] font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        <Icon className="w-[18px] h-[18px] shrink-0" aria-hidden="true" />
        <span className="truncate">{current.label}</span>
        <span className="sr-only">, choose a Console page</span>
        {badge && <CountBadge badge={badge} />}
        {elsewhere && (
          <span className="shrink-0 w-2 h-2 rounded-full bg-warning">
            <span className="sr-only">Another page needs a look</span>
          </span>
        )}
        <ChevronDown className="w-4 h-4 shrink-0 text-ink-secondary" aria-hidden="true" />
      </button>
      {open && (
        <NavSheet title="Console" onClose={() => setOpen(false)}>
          {CONSOLE_GROUPS.map((group) => (
            <div key={group.label ?? 'overview'} role={group.label ? 'group' : undefined} aria-label={group.label}>
              {group.label && (
                <div aria-hidden="true" className="px-3 pt-3 pb-1 text-[13px] font-semibold text-ink-secondary">
                  {group.label}
                </div>
              )}
              {group.sections.map((item) => {
                const RowIcon = item.icon;
                const count = badges[item.id];
                return (
                  <NavSheetRow
                    key={item.id}
                    href={hrefFor(item.id)}
                    onNavigate={() => {
                      setOpen(false);
                      onSectionChange(item.id);
                    }}
                    active={section === item.id}
                    icon={<RowIcon className="w-5 h-5" aria-hidden="true" />}
                    label={item.label}
                    compact
                    trailing={count ? <CountBadge badge={count} /> : undefined}
                  />
                );
              })}
            </div>
          ))}
        </NavSheet>
      )}
    </div>
  );
}
