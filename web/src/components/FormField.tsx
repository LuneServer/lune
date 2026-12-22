import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { AlertCircle, Eye, EyeOff } from 'lucide-react';

/** A full-width text field in the sign-in pages and the small forms in Settings. */
export const FIELD_CLASS =
  'w-full h-12 rounded-xl bg-canvas border border-tone/12 px-3.5 text-base text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 transition-colors aria-invalid:border-danger/60';

/** The one main button of a small form, full width. */
export const FORM_PRIMARY =
  'w-full inline-flex items-center justify-center gap-2 min-h-12 px-5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-[15px] transition-colors cursor-pointer aria-disabled:opacity-60 aria-disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas';

/** A quieter button beside or under the main one. */
export const FORM_SECONDARY =
  'inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

/** A text-only button. */
export const FORM_LINK =
  'inline-flex items-center justify-center min-h-11 px-3 -mx-3 rounded-full text-sm font-semibold text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'className'> {
  label: string;
  hint?: ReactNode;
  className?: string;
}

/** A label, a text field and an optional line of help under it. */
export function TextField({ label, hint, className = '', ...input }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block mb-1.5 text-[13px] font-medium text-ink-secondary">
        {label}
      </label>
      <input id={id} aria-describedby={hint ? `${id}-hint` : undefined} {...input} className={`${FIELD_CLASS} ${className}`} />
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-[13px] text-ink-secondary leading-snug">
          {hint}
        </p>
      )}
    </div>
  );
}

/**
 * A password or PIN with a button to show what was typed. It is hidden again when the form is sent,
 * so browsers and password managers still recognise the field and offer to save it.
 */
export function PasswordField({
  label,
  hint,
  className = '',
  noun = 'password',
  ...input
}: Omit<FieldProps, 'type'> & { noun?: string }) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const hide = () => setShown(false);
    form.addEventListener('submit', hide);
    return () => form.removeEventListener('submit', hide);
  }, []);

  const Icon = shown ? EyeOff : Eye;
  return (
    <div>
      <label htmlFor={id} className="block mb-1.5 text-[13px] font-medium text-ink-secondary">
        {label}
      </label>
      <div className="relative">
        <input
          ref={ref}
          id={id}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={hint ? `${id}-hint` : undefined}
          {...input}
          type={shown ? 'text' : 'password'}
          className={`${FIELD_CLASS} pr-12 ${className}`}
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-label={`${shown ? 'Hide' : 'Show'} ${noun}`}
          title={`${shown ? 'Hide' : 'Show'} ${noun}`}
          className="absolute right-0.5 top-0.5 w-11 h-11 rounded-full grid place-items-center text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
        >
          <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
        </button>
      </div>
      {hint && (
        <p id={`${id}-hint`} className="mt-1.5 text-[13px] text-ink-secondary leading-snug">
          {hint}
        </p>
      )}
    </div>
  );
}

/** What went wrong and what to do about it. The colour is mixed with the text colour to stay readable in both themes. */
export function FormError({ children, className = '' }: { children?: ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <div
      role="alert"
      className={`flex items-start gap-2.5 text-[15px] leading-snug text-[color-mix(in_srgb,var(--lune-status-danger)_82%,var(--lune-tone))] ${className}`}
    >
      <AlertCircle className="w-[18px] h-[18px] mt-px shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}
