/** Rows that belong to one calendar day in the viewer's time zone. */
export interface DayGroup<T> {
  /** Local calendar day, e.g. "2026-12-21"; "" when the date can't be read. */
  key: string;
  label: string;
  items: T[];
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "Today", "Yesterday", "Saturday 19 December", and with the year once it isn't this one. */
export function dayLabel(d: Date, now: Date = new Date(), locale?: string): string {
  if (Number.isNaN(d.getTime())) return 'Date not known';
  const key = dayKey(d);
  if (key === dayKey(now)) return 'Today';
  // By calendar day, not 24 hours: a day is 23 or 25 hours long when the clocks change.
  if (key === dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'Yesterday';
  return d.toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** Splits an already sorted list into days, keeping its order. */
export function groupByDay<T>(
  items: readonly T[],
  dateOf: (item: T) => string,
  now: Date = new Date(),
  locale?: string,
): DayGroup<T>[] {
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const d = new Date(dateOf(item));
    const key = Number.isNaN(d.getTime()) ? '' : dayKey(d);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(d, now, locale), items: [item] });
  }
  return groups;
}
