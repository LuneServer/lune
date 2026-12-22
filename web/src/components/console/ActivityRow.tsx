import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, Server, ShieldAlert, UserRound } from 'lucide-react';
import type { AuditEvent } from '../../lib/api';
import { describeEvent, personName, visibleText } from './activityText';
import { formatEventTime, formatExactTime, isAlertEvent } from './auditUtils';

/** The person's initial; a warning shield for failed sign-ins; a plain icon when nobody is named. */
function Lead({ ev, alert }: { ev: AuditEvent; alert: boolean }) {
  const base = 'grid place-items-center w-9 h-9 shrink-0 rounded-full';
  if (alert) {
    return (
      <span className={`${base} bg-warning/15 text-warning`}>
        <ShieldAlert className="w-[17px] h-[17px]" aria-hidden="true" />
      </span>
    );
  }
  if (ev.actor) {
    return (
      <span aria-hidden="true" className={`${base} bg-tone/[0.12] text-sm font-semibold text-ink`}>
        {(Array.from(personName(ev.actor))[0] ?? '?').toUpperCase()}
      </span>
    );
  }
  const Icon = ev.event_type.startsWith('security.') ? Server : UserRound;
  return (
    <span className={`${base} bg-tone/[0.08] text-ink-secondary`}>
      <Icon className="w-[17px] h-[17px]" aria-hidden="true" />
    </span>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-secondary">{label}</dt>
      <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

function account(ev: AuditEvent): string | null {
  if (ev.actor) return `${personName(ev.actor)} (${ev.actor.username})`;
  return ev.actor_id ? `No longer exists (${ev.actor_id})` : null;
}

/**
 * One audit log entry as a sentence. Pressing it opens what the log really holds: the address, the
 * exact time and the server's own words, unchanged.
 */
export function ActivityRow({
  ev,
  showDate = false,
  repeats,
}: {
  ev: AuditEvent;
  /** Lists without day headings say the day beside the time. */
  showDate?: boolean;
  /** Identical entries in a row shown as one line, with the time of the first. */
  repeats?: { count: number; since: string };
}) {
  const [open, setOpen] = useState(false);
  const factsId = useId();
  const alert = isAlertEvent(ev);
  const { parts, note } = describeEvent(ev);
  const who = account(ev);
  const time = showDate ? formatEventTime(ev.created_at) : formatEventTime(ev.created_at, new Date(ev.created_at));

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? factsId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="group flex w-full items-start gap-3 sm:gap-3.5 py-3 text-left cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        <Lead ev={ev} alert={alert} />
        <span className={`block min-w-0 flex-1 ${note ? '' : 'pt-[7px]'}`}>
          <span className="block text-[15px] leading-[1.45] text-ink [overflow-wrap:anywhere]">
            {parts.map((part, i) =>
              part.strong ? (
                <bdi key={i} className="font-semibold">
                  {part.text}
                </bdi>
              ) : (
                <span key={i}>{part.text}</span>
              ),
            )}
            {repeats && repeats.count > 1 && (
              <span className="text-ink-secondary tabular-nums"> ×{repeats.count}</span>
            )}
          </span>
          {note && (
            <span className="block mt-0.5 text-[13px] leading-[1.45] text-ink-secondary [overflow-wrap:anywhere]">{note}</span>
          )}
        </span>
        <time
          dateTime={ev.created_at}
          className="shrink-0 pt-2 text-[13px] text-ink-secondary tabular-nums whitespace-nowrap"
        >
          {time}
        </time>
        <ChevronDown
          aria-hidden="true"
          className={`w-4 h-4 mt-[9px] shrink-0 text-ink-secondary group-hover:text-ink motion-safe:transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <dl
          id={factsId}
          className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 mb-3 sm:ml-[50px] rounded-xl bg-tone/[0.05] px-4 py-3 text-[13px] leading-[1.45]"
        >
          <Fact label="Address">{ev.client_ip || 'Not recorded'}</Fact>
          <Fact label="Time">
            <span className="tabular-nums">{formatExactTime(ev.created_at)}</span>
          </Fact>
          {repeats && repeats.count > 1 && (
            <Fact label="Repeated">
              <span className="tabular-nums">
                {repeats.count} times since {formatExactTime(repeats.since)}
              </span>
            </Fact>
          )}
          {who && <Fact label="Account">{who}</Fact>}
          <Fact label="In the log">
            <span className="font-mono text-xs">
              {visibleText(ev.event_type)}
              {ev.detail && (
                <>
                  <br />
                  {visibleText(ev.detail)}
                </>
              )}
            </span>
          </Fact>
        </dl>
      )}
    </li>
  );
}
