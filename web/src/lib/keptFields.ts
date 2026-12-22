/** "tagline", "tagline and year", "tagline, year and genres". Labels are lower-cased for mid-sentence use. */
export function joinLabels(labels: string[]): string {
  const words = labels.map((l) => l[0].toLowerCase() + l.slice(1));
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function capitalised(text: string): string {
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

/** The fields kept after saving: those chosen, and every changed one when changes can't go without. */
export function keptKeys<K>(chosen: ReadonlySet<K>, changed: readonly K[], changesStayKept: boolean): Set<K> {
  return new Set(changesStayKept ? [...chosen, ...changed] : chosen);
}

export interface KeepChanges {
  /** Labels of fields Lune will leave alone from now on, because of what was done here. */
  keeping: string[];
  /** Labels of fields that were kept before and won't be after saving. */
  releasing: string[];
  /** Labels of fields with a new value that isn't kept. */
  unprotected: string[];
}

/** What saving will do to the fields Lune fills in by itself, in one or two short sentences. */
export function keepSummary({ keeping, releasing, unprotected }: KeepChanges, noun: string): string {
  const out: string[] = [];
  if (keeping.length > 0) {
    const what = keeping.length > 3 ? `${keeping.length} details` : capitalised(joinLabels(keeping));
    out.push(`${what} will be kept when Lune next looks up this ${noun}.`);
  }
  if (unprotected.length > 0) {
    out.push(`Lune may replace your change to the ${joinLabels(unprotected)}, because it isn’t kept.`);
  }
  const released = releasing.filter((l) => !unprotected.includes(l));
  if (released.length > 0) out.push(`Lune will update the ${joinLabels(released)} again.`);
  return out.join(' ');
}

/** What closing without saving throws away. */
export function lostChanges(labels: string[]): string {
  if (labels.length === 1) return `Your change to the ${joinLabels(labels)} will be lost.`;
  if (labels.length <= 3) return `Your changes to the ${joinLabels(labels)} will be lost.`;
  return `Your ${labels.length} changes will be lost.`;
}
