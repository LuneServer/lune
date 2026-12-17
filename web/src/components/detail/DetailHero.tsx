import { useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

/*
 * Shared pieces of the title pages (film, episode, series): one big picture with the copy and
 * actions on it, then a tabbed panel below. The hero is cinema-dark in both themes; the art fades
 * out at its foot into whatever the page sits on (the ambient wash in dark, the light canvas in light).
 */

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70';

/** The one white pill per screen: Play / Resume. Same recipe as Home's. */
export const PRIMARY_PILL = `relative overflow-hidden inline-flex items-center gap-2.5 h-11 sm:h-12 pl-5 pr-6 max-w-full min-w-0 rounded-full bg-white hover:bg-[#e5e5ea] text-[#0c0d12] text-[15px] font-semibold tabular-nums transition-colors cursor-pointer ${FOCUS_RING} focus-visible:ring-offset-2 focus-visible:ring-offset-black/40`;

/** Secondary actions over artwork. Labels drop below `sm` and the pill becomes a circle. */
export const GLASS_PILL = `lune-glass inline-flex items-center justify-center gap-2 w-11 sm:w-auto h-11 sm:h-12 sm:px-5 rounded-full text-ink text-[15px] font-semibold hover:bg-white/20 disabled:opacity-60 transition-colors cursor-pointer ${FOCUS_RING}`;

/** Labelled glass pill that keeps its label on phones, where it shares a row with its pair (Watch Together, Watchlist). */
export const GLASS_PILL_LABELLED = `lune-glass inline-flex items-center justify-center gap-2 h-11 sm:h-12 px-4 sm:px-5 rounded-full text-ink text-[15px] font-semibold whitespace-nowrap hover:bg-white/20 disabled:opacity-60 transition-colors cursor-pointer ${FOCUS_RING}`;

/** Icon-only glass control over artwork. */
export const GLASS_ROUND = `lune-glass grid place-items-center w-11 h-11 sm:w-12 sm:h-12 shrink-0 rounded-full text-ink hover:bg-white/20 disabled:opacity-60 transition-colors cursor-pointer ${FOCUS_RING}`;

/** Small glass pill for the top row (Back, Prev / Next) and pre-play pickers. */
export const GLASS_CHIP = `lune-glass lune-hit inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full text-sm font-medium text-ink hover:bg-white/20 transition-colors cursor-pointer ${FOCUS_RING}`;

/** Resume progress drawn inside the white pill. */
export function PillProgress({ pct }: { pct: number }) {
  if (pct <= 0) return null;
  return (
    <span aria-hidden="true" className="absolute left-5 right-6 bottom-[7px] h-[3px] rounded-full bg-black/15 overflow-hidden">
      <span className="block h-full rounded-full bg-[#0c0d12]/70" style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Display size by title length, so a long title wraps to two lines instead of four. */
export function heroTitleClass(title: string): string {
  const n = title.length;
  const size =
    n <= 16
      ? 'text-[40px] sm:text-6xl lg:text-[80px] xl:text-[96px]'
      : n <= 30
        ? 'text-[34px] sm:text-5xl lg:text-[64px] xl:text-[72px]'
        : 'text-[30px] sm:text-[42px] lg:text-[52px] xl:text-[56px]';
  return `${size} font-bold tracking-[-0.04em] leading-[0.98] pb-[0.06em] text-balance break-words`;
}

interface HeroProps {
  /** Wide artwork candidates, best first (an episode's still, then its series backdrop). Falls through on load errors. */
  art?: (string | undefined)[];
  backLabel: string;
  onBack: () => void;
  /** Right side of the top row (episode Prev / Next). */
  topRight?: ReactNode;
  children: ReactNode;
}

export function DetailHero({ art = [], backLabel, onBack, topRight, children }: HeroProps) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = art.find((a): a is string => Boolean(a) && !failed.includes(a!));
  return (
    <section data-theme="dark" className="relative text-ink">
      {/* The picture runs under the floating rail to the window's left edge. */}
      <div aria-hidden="true" className="lune-detail-art absolute inset-y-0 right-0 left-0 md:-left-[88px] lg:-left-[256px]">
        {src ? (
          <img
            key={src}
            src={src}
            alt=""
            onError={() => setFailed((f) => [...f, src])}
            className="absolute inset-0 w-full h-full object-cover object-[50%_22%]"
          />
        ) : (
          <div className="absolute inset-0 bg-[radial-gradient(90%_70%_at_70%_20%,#2a2f3a_0%,#0c0d12_70%)]" />
        )}
        <div className="lune-detail-scrim absolute inset-0" />
      </div>

      <div className="relative min-h-[min(68svh,560px)] sm:min-h-[min(68vh,640px)] flex flex-col px-4 sm:px-6 lg:px-12 pt-4 sm:pt-6 pb-14 sm:pb-[60px]">
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={onBack} className={GLASS_CHIP}>
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            {backLabel}
          </button>
          {topRight}
        </div>
        <div className="mt-auto pt-16 sm:pt-24 flex flex-col gap-3 sm:gap-4 max-w-[760px]">{children}</div>
      </div>
    </section>
  );
}

/** Loading stand-in shaped like the hero, so the page doesn't jump when the title arrives. */
export function DetailHeroSkeleton({ backLabel, onBack }: { backLabel: string; onBack: () => void }) {
  return (
    <DetailHero backLabel={backLabel} onBack={onBack}>
      <div aria-busy="true" aria-label="Loading" className="flex flex-col gap-4">
        <div className="h-16 w-[min(28rem,80%)] rounded-2xl bg-white/[0.08] animate-pulse" />
        <div className="h-4 w-64 rounded-full bg-white/[0.08] animate-pulse" />
        <div className="h-12 w-40 rounded-full bg-white/[0.08] animate-pulse" />
      </div>
    </DetailHero>
  );
}

/** Plain-text synopsis on the picture: three lines, the full text lives in Details. */
export function HeroSynopsis({ text }: { text?: string }) {
  if (!text) return null;
  return <p className="text-[15px] sm:text-[17px] leading-relaxed text-white/85 line-clamp-3 max-w-[600px]">{text}</p>;
}

/** Certificate / edition box in the meta line. */
export function MetaBox({ children }: { children: ReactNode }) {
  return (
    <span className="px-1.5 py-px rounded border border-white/30 text-[12px] font-semibold text-ink tracking-wide">
      {children}
    </span>
  );
}
