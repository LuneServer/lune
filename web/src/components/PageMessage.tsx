import type { ReactNode } from 'react';
import { TONAL_BUTTON } from './requests/parts';

/** A page that isn't open to this person, or is turned off: its title, why, and one way on. */
export function PageMessage({
  page,
  title,
  text,
  action,
}: {
  page: string;
  title: string;
  text: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div>
      <h1 className="text-[34px] sm:text-[44px] font-bold tracking-[-0.04em] leading-[1.02] text-ink">{page}</h1>
      <div className="py-16 flex flex-col items-center gap-3 text-center">
        <h2 className="text-lg font-semibold tracking-[-0.02em] text-ink">{title}</h2>
        <p className="text-[15px] text-ink-secondary max-w-md">{text}</p>
        {action && (
          <button type="button" onClick={action.onClick} className={`${TONAL_BUTTON} mt-2`}>
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}
