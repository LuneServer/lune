import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, ImageIcon, Loader2, Lock, LockOpen, Plus, Trash2, X } from 'lucide-react';
import type { CastEdit } from '../lib/api';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';

export type MetadataFieldKind = 'text' | 'textarea' | 'year' | 'rating' | 'date' | 'list' | 'cast';

export interface MetadataFieldDef<K extends string> {
  key: K;
  label: string;
  kind: MetadataFieldKind;
  placeholder?: string;
  /** Extra line shown under the field while it is locked (e.g. what unlocking does). */
  unlockNote?: string;
}

interface Props<K extends string> {
  eyebrow: string;
  heading: string;
  subtitle?: string;
  fields: MetadataFieldDef<K>[];
  /** Current values as text; lists are comma-separated, empty numbers are ''. */
  initial: Record<K, string>;
  initialLocked: readonly K[];
  /** Saves the changed values (as typed) and the full lock list. Throws to show an error. */
  onSave: (changed: Partial<Record<K, string>>, locked: K[]) => Promise<void>;
  onClose: () => void;
  /** Opens the image editor instead (shown as a button in the header). */
  onEditImages?: () => void;
  /**
   * Existing values to offer for list fields (e.g. the library's genres), so admins reuse them
   * instead of creating near-duplicate filters.
   */
  suggestions?: Partial<Record<K, string[]>>;
}

/**
 * Suggestions for the entry being typed in a comma-separated list: values starting with (then
 * containing) it, minus entries already in the list. With nothing typed yet, the first few.
 */
function listSuggestions(text: string, options: string[], max = 8): { token: string; matches: string[] } {
  const parts = text.split(',');
  const token = parts[parts.length - 1].trim().toLowerCase();
  const used = new Set(parts.slice(0, -1).map((p) => p.trim().toLowerCase()).filter(Boolean));
  const free = options.filter((o) => !used.has(o.toLowerCase()) && o.toLowerCase() !== token);
  if (!token) return { token, matches: free.slice(0, max) };
  const starts = free.filter((o) => o.toLowerCase().startsWith(token));
  const contains = free.filter((o) => !o.toLowerCase().startsWith(token) && o.toLowerCase().includes(token));
  return { token, matches: [...starts, ...contains].slice(0, max) };
}

/** Replaces the entry being typed with value and leaves the cursor ready for the next one. */
function applyListSuggestion(text: string, value: string): string {
  const parts = text.split(',').slice(0, -1).map((p) => p.trim()).filter(Boolean);
  return [...parts, value].join(', ') + ', ';
}

/** Cast as the editor stores it: a JSON array of {name, role}. */
export function castFieldValue(cast: { name: string; role?: string }[]): string {
  return JSON.stringify(cast.map((c) => ({ name: c.name, role: c.role ?? '' })));
}

/** Parses an edited cast field, dropping rows without a name. */
export function parseCastField(text: string): CastEdit[] {
  try {
    const rows = JSON.parse(text) as CastEdit[];
    return rows
      .map((r) => ({ name: (r.name ?? '').trim(), role: (r.role ?? '').trim() }))
      .filter((r) => r.name);
  } catch {
    return [];
  }
}

const inputClass =
  'w-full min-h-11 rounded-xl bg-canvas border border-tone/12 px-3.5 py-2.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

function CastEditor({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  let rows: CastEdit[] = [];
  try {
    rows = JSON.parse(value) as CastEdit[];
  } catch {
    rows = [];
  }
  const set = (next: CastEdit[]) => onChange(JSON.stringify(next));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const next = rows.slice();
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
  };
  const iconBtn =
    'w-11 h-11 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';
  return (
    <div id={id} className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-ink-secondary">No cast members.</p>}
      <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input
              type="text"
              aria-label={`Cast member ${i + 1} name`}
              value={r.name}
              placeholder="Name"
              onChange={(e) => set(rows.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))}
              className={`${inputClass} flex-1 min-w-0`}
            />
            <input
              type="text"
              aria-label={`Cast member ${i + 1} role`}
              value={r.role ?? ''}
              placeholder="Role"
              onChange={(e) => set(rows.map((x, k) => (k === i ? { ...x, role: e.target.value } : x)))}
              className={`${inputClass} flex-1 min-w-0`}
            />
            <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={iconBtn}>
              <ArrowUp className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Move down"
              disabled={i === rows.length - 1}
              onClick={() => move(i, 1)}
              className={iconBtn}
            >
              <ArrowDown className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`Remove ${r.name || 'cast member'}`}
              onClick={() => set(rows.filter((_, k) => k !== i))}
              className={`${iconBtn} hover:text-danger hover:bg-danger/10`}
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => set([...rows, { name: '', role: '' }])}
        className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
      >
        <Plus className="w-4 h-4" aria-hidden="true" />
        Add cast member
      </button>
      <p className="text-xs text-ink-secondary">Headshots stay with members whose name is unchanged.</p>
    </div>
  );
}

/** Splits a comma-separated list into trimmed, non-empty entries. */
export function parseListField(text: string): string[] {
  return text
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/** Validates one field as typed; returns an error message or ''. */
function validate(kind: MetadataFieldKind, label: string, raw: string, required: boolean): string {
  const v = raw.trim();
  if (required && !v) return `${label} cannot be empty`;
  if (!v) return '';
  switch (kind) {
    case 'year': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1880 || n > 2200) return 'Year must be between 1880 and 2200';
      return '';
    }
    case 'rating': {
      const n = Number(v);
      if (Number.isNaN(n) || n < 0 || n > 10) return 'Rating must be between 0 and 10';
      return '';
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? '' : 'Use YYYY-MM-DD';
    default:
      return '';
  }
}

/**
 * Admin metadata editor with per-field locks. Editing a field locks it (unless the admin
 * toggled that lock themselves); locked fields keep their values through library scans,
 * refreshes and re-matches.
 */
export function MetadataEditorModal<K extends string>({
  eyebrow,
  heading,
  subtitle,
  fields,
  initial,
  initialLocked,
  onSave,
  onClose,
  onEditImages,
  suggestions,
}: Props<K>) {
  useBodyScrollLock(true);
  const [values, setValues] = useState<Record<K, string>>(initial);
  const [locked, setLocked] = useState<Set<K>>(() => new Set(initialLocked));
  const [lockTouched, setLockTouched] = useState<Set<K>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [focusedList, setFocusedList] = useState<K | null>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      prev?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saving, onClose]);

  // A trailing ", " left by a picked suggestion is not a change.
  const norm = (k: K, v: string) =>
    fields.find((f) => f.key === k)?.kind === 'list' ? v.replace(/[\s,]+$/, '').trim() : v.trim();
  const changed = useMemo(() => {
    const out: Partial<Record<K, string>> = {};
    for (const f of fields) {
      if (norm(f.key, values[f.key]) !== norm(f.key, initial[f.key])) out[f.key] = values[f.key];
    }
    return out;
  }, [fields, values, initial]);

  const lockList = fields.map((f) => f.key).filter((k) => locked.has(k));
  const locksChanged =
    lockList.length !== initialLocked.length || lockList.some((k) => !initialLocked.includes(k));
  const dirty = Object.keys(changed).length > 0 || locksChanged;

  const fieldErrors = useMemo(() => {
    const out: Partial<Record<K, string>> = {};
    for (const f of fields) {
      const msg = validate(f.kind, f.label, values[f.key], f.key === 'title');
      if (msg) out[f.key] = msg;
    }
    return out;
  }, [fields, values]);
  const hasErrors = Object.keys(fieldErrors).length > 0;

  function setValue(key: K, v: string) {
    setValues((cur) => ({ ...cur, [key]: v }));
    // Editing a field locks it, unless the admin already chose this field's lock state.
    if (!lockTouched.has(key)) {
      setLocked((cur) => {
        const next = new Set(cur);
        if (norm(key, v) !== norm(key, initial[key])) next.add(key);
        else if (!initialLocked.includes(key)) next.delete(key);
        return next;
      });
    }
  }

  function toggleLock(key: K) {
    setLockTouched((cur) => new Set(cur).add(key));
    setLocked((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving || !dirty || hasErrors) return;
    setSaving(true);
    setError('');
    try {
      await onSave(changed, lockList);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save metadata');
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="metadata-editor-title"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-auto sm:max-h-[90dvh] sm:max-w-2xl flex flex-col sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden"
      >
        <header className="px-5 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top))] sm:pt-5 pb-4 border-b border-tone/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="metadata-editor-title" className="text-lg font-semibold tracking-[-0.02em] text-ink">
              {eyebrow}
            </h2>
            <p className="text-sm text-ink-secondary truncate mt-0.5">
              {heading}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onEditImages && (
              <button
                type="button"
                disabled={saving}
                onClick={onEditImages}
                className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-xs font-semibold text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                Edit images
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              aria-label="Close metadata editor"
              className="w-11 h-11 -mr-2 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 sm:px-6 py-5 space-y-4">
          {error && (
            <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-4 py-3 text-sm text-danger">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
            {fields.map((f) => {
              const isLocked = locked.has(f.key);
              const fieldError = fieldErrors[f.key];
              const wide = f.kind === 'textarea' || f.kind === 'list' || f.kind === 'cast' || f.key === 'title';
              const id = `meta-${f.key}`;
              return (
                <div key={f.key} className={wide ? 'sm:col-span-2' : ''}>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor={id} className="text-xs font-medium text-ink-secondary">
                      {f.label}
                    </label>
                    <button
                      type="button"
                      onClick={() => toggleLock(f.key)}
                      aria-pressed={isLocked}
                      aria-label={`${isLocked ? 'Unlock' : 'Lock'} ${f.label}`}
                      title={
                        isLocked
                          ? 'Locked: scans and refreshes keep this value'
                          : 'Unlocked: scans and refreshes may replace this value'
                      }
                      className={`inline-flex items-center justify-center gap-1.5 h-11 min-w-11 px-3 -my-1.5 -mr-1.5 rounded-full text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                        isLocked
                          ? 'bg-tone/12 text-ink'
                          : 'text-ink-secondary hover:text-ink hover:bg-tone/[0.06]'
                      }`}
                    >
                      {isLocked ? <Lock className="w-3.5 h-3.5" aria-hidden="true" /> : <LockOpen className="w-3.5 h-3.5" aria-hidden="true" />}
                      {isLocked && "Locked"}
                    </button>
                  </div>
                  {f.kind === 'cast' ? (
                    <CastEditor id={id} value={values[f.key]} onChange={(v) => setValue(f.key, v)} />
                  ) : f.kind === 'textarea' ? (
                    <textarea
                      id={id}
                      rows={5}
                      value={values[f.key]}
                      placeholder={f.placeholder}
                      onChange={(e) => setValue(f.key, e.target.value)}
                      className={`${inputClass} resize-y leading-relaxed`}
                    />
                  ) : (
                    <input
                      id={id}
                      type="text"
                      inputMode={f.kind === 'year' ? 'numeric' : f.kind === 'rating' ? 'decimal' : undefined}
                      value={values[f.key]}
                      placeholder={f.placeholder ?? (f.kind === 'list' ? 'Separate entries with commas' : undefined)}
                      onChange={(e) => setValue(f.key, e.target.value)}
                      onFocus={() => f.kind === 'list' && setFocusedList(f.key)}
                      onBlur={() => setFocusedList((cur) => (cur === f.key ? null : cur))}
                      aria-invalid={Boolean(fieldError)}
                      className={`${inputClass} ${f.kind === 'year' || f.kind === 'rating' || f.kind === 'date' ? 'tabular-nums' : ''} ${
                        fieldError ? 'border-danger/60' : ''
                      }`}
                    />
                  )}
                  {f.kind === 'list' && focusedList === f.key && (suggestions?.[f.key]?.length ?? 0) > 0 && (() => {
                    const { token, matches } = listSuggestions(values[f.key], suggestions?.[f.key] ?? []);
                    if (matches.length === 0) return null;
                    return (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label={`Existing ${f.label.toLowerCase()}`}>
                        <span className="text-xs text-ink-secondary">{token ? 'Matching:' : 'In this library:'}</span>
                        {matches.map((m) => (
                          <button
                            key={m}
                            type="button"
                            // Keep focus in the input so the list stays open for the next pick.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setValue(f.key, applyListSuggestion(values[f.key], m))}
                            className="h-11 px-3.5 rounded-full border border-tone/12 hover:border-tone/30 bg-canvas text-xs font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                  {fieldError ? (
                    <p className="mt-1.5 text-xs text-danger">{fieldError}</p>
                  ) : isLocked && f.unlockNote ? (
                    <p className="mt-1.5 text-xs text-ink-secondary">{f.unlockNote}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <footer className="px-5 sm:px-6 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:py-4 border-t border-tone/[0.08] bg-canvas/40 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <p className="text-xs text-ink-secondary tabular-nums">
            {lockList.length === 0
              ? 'Nothing locked: scans may replace every field.'
              : lockList.length === 1
                ? '1 locked field keeps its value through scans, refreshes and re-matches.'
                : `${lockList.length} locked fields keep their values through scans, refreshes and re-matches.`}
          </p>
          <div className="flex items-center gap-2.5 ml-auto shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-11 px-5 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !dirty || hasErrors}
              className="inline-flex items-center gap-2 h-11 px-6 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {saving && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
              Save
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
