/** Which item an arrow-key press in a menu lands on; `null` when the key doesn't move focus. */
export function nextMenuIndex(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowDown':
      return current < 0 ? 0 : (current + 1) % count;
    case 'ArrowUp':
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** The next item after `current` whose label starts with `char`, wrapping round; `null` when none does. */
export function typeaheadIndex(char: string, current: number, labels: readonly string[]): number | null {
  const wanted = char.trim().toLowerCase();
  if (!wanted) return null;
  for (let step = 1; step <= labels.length; step++) {
    const i = (Math.max(current, -1) + step) % labels.length;
    if (labels[i].trim().toLowerCase().startsWith(wanted)) return i;
  }
  return null;
}
