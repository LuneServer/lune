import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

interface Props {
  children: ReactNode;
  label?: string;
  hideLabel?: string;
  className?: string;
}

/**
 * Quiet inline disclosure used in Console settings so each setting stays on one
 * plain line while full caveats, defaults, and examples remain one tap away.
 */
export function LearnMore({
  children,
  label = 'Learn more',
  hideLabel = 'Hide details',
  className = '',
}: Props) {
  const [open, setOpen] = useState(false);
  const contentId = useId();

  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 mt-1 -ml-1 px-1 py-0.5 rounded-md text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        <span>{open ? hideLabel : label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div
          id={contentId}
          className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary space-y-1.5"
        >
          {children}
        </div>
      )}
    </div>
  );
}
