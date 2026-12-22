import type { ReactNode } from 'react';
import { LuneMark } from './LuneMark';
import { ThemeButton } from './ThemeSwitcher';

interface Props {
  title: string;
  intro?: ReactNode;
  /** Buttons beside the theme button (Sign out). */
  actions?: ReactNode;
  /** Wider and nearer the top, for pages with more on them than a short form. */
  tall?: boolean;
  children?: ReactNode;
}

/** Every page before Home: one plain column on the canvas, a small mark, and what the page is for. */
export function AuthLayout({ title, intro, actions, tall = false, children }: Props) {
  return (
    <div className="lune-backdrop relative min-h-dvh">
      <div className="absolute z-10 top-[max(1rem,env(safe-area-inset-top))] right-4 sm:top-6 sm:right-6 flex items-center gap-2">
        {actions}
        <ThemeButton />
      </div>
      <main
        className={`mx-auto w-full px-6 pb-[max(2.5rem,env(safe-area-inset-bottom))] ${
          tall
            ? 'max-w-[528px] pt-[84px] sm:pt-[90px]'
            : 'max-w-[448px] pt-[100px] sm:pt-[max(100px,17vh)] [@media(max-height:500px)]:pt-16'
        }`}
      >
        <div className="flex items-center gap-3 mb-[26px]">
          <LuneMark alt="" className="w-6 h-6" />
          <span className="text-xl font-bold tracking-[-0.02em] leading-none text-ink">Lune</span>
        </div>
        <h1 className="text-[30px] sm:text-[34px] font-bold tracking-[-0.025em] leading-[1.2] text-ink text-balance">{title}</h1>
        {intro && <p className="mt-1.5 text-base leading-[1.43] text-ink-secondary">{intro}</p>}
        {children}
      </main>
    </div>
  );
}
