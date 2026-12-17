/**
 * The one on/off switch used across Lune Web (Settings, Console).
 *
 * - On: accent track (white in dark, near-black in light) with an on-accent knob.
 * - Off: a translucent `tone` track that stays visible on surface and elevated cards in
 *   both themes, with a white knob (the old `bg-elevated` + hairline track nearly vanished
 *   on dark cards).
 * - `loading`: the value is not known yet. Renders a pulsing track with no knob, so a
 *   setting that is on never flashes as off while its config loads.
 */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  loading = false,
  size = 'md',
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name (the visible row title is usually enough). */
  label: string;
  disabled?: boolean;
  loading?: boolean;
  size?: 'sm' | 'md';
}) {
  const track = size === 'sm' ? 'h-4 w-7' : 'h-6 w-11';
  const knob = size === 'sm' ? 'h-3 w-3' : 'h-5 w-5';
  const shift = size === 'sm' ? 'translate-x-3' : 'translate-x-5';

  if (loading) {
    return (
      <span
        role="switch"
        aria-checked="false"
        aria-disabled="true"
        aria-busy="true"
        aria-label={label}
        className={`inline-block shrink-0 rounded-full bg-tone/10 motion-safe:animate-pulse ${track}`}
      />
    );
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface before:content-[''] before:absolute before:-inset-y-2.5 before:-inset-x-1 ${track} ${
        checked ? 'bg-accent' : 'bg-tone/20 hover:bg-tone/25'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block rounded-full shadow-sm transition-transform motion-reduce:transition-none ${knob} ${
          checked ? `${shift} bg-on-accent` : 'translate-x-0 bg-white'
        }`}
      />
    </button>
  );
}
