interface NamedLibrary {
  id: string;
  name: string;
  kind: string;
}

function initials(name: string, count: number): string {
  const words = name.trim().split(/[\s\-_/·]+/).filter(Boolean);
  return words
    .slice(0, count)
    .map((w) => Array.from(w)[0].toUpperCase())
    .join('');
}

/**
 * Letters that tell libraries with the same icon apart in the icons-only sidebar. Libraries whose icon
 * is theirs alone aren't in the map. "Movies" and "Movies 4K" would both be M, so those become M and M4.
 */
export function libraryMarks(libraries: readonly NamedLibrary[]): Map<string, string> {
  const marks = new Map<string, string>();
  const byKind = new Map<string, NamedLibrary[]>();
  for (const lib of libraries) byKind.set(lib.kind, [...(byKind.get(lib.kind) ?? []), lib]);
  for (const group of byKind.values()) {
    if (group.length < 2) continue;
    const first = group.map((lib) => initials(lib.name, 1));
    group.forEach((lib, i) => {
      if (!first[i]) return;
      const shared = first.filter((m) => m === first[i]).length > 1;
      marks.set(lib.id, shared ? initials(lib.name, 2) : first[i]);
    });
  }
  return marks;
}
