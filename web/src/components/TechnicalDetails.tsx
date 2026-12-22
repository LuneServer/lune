import { useId, useState } from 'react';

/** The exact error text for an admin tracing a problem, hidden until asked for. Goes under a plain sentence. */
export function TechnicalDetails({ text, className = '' }: { text?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!text) return null;
  return (
    <div className={`text-[13px] text-ink-secondary ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className="lune-hit relative underline decoration-tone/40 underline-offset-2 hover:text-ink hover:decoration-current rounded-sm cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        {open ? 'Hide details' : 'Show details'}
      </button>
      {open && (
        <p id={id} className="mt-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">
          {text}
        </p>
      )}
    </div>
  );
}
