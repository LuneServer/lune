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
  /** Opens the image editor instead (shown as a link in the header). */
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
    'p-1.5 rounded-md text-ink-muted hover:text-ink hover:bg-elevated transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-default';
  return (
    <div id={id} className="space-y-1.5">
      {rows.length === 0 && <p className="text-xs text-ink-muted">No cast members.</p>}
      <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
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
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="Move down"
              disabled={i === rows.length - 1}
              onClick={() => move(i, 1)}
              className={iconBtn}
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label={`Remove ${r.name || 'cast member'}`}
              onClick={() => set(rows.filter((_, k) => k !== i))}
              className={`${iconBtn} hover:text-danger`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => set([...rows, { name: '', role: '' }])}
        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-elevated border border-tone/10 transition-colors cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
        Add cast member
      </button>
      <p className="text-[11px] text-ink-muted">Headshots stay with members whose name is unchanged.</p>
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

const inputClass =
  'w-full rounded-lg bg-canvas border border-hairline px-3 py-2 text-base sm:text-sm text-ink placeholder:text-ink-muted focus:outline-none focus:border-tone/50';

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
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col rounded-2xl bg-surface/92 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl overflow-hidden"
      >
        <div className="px-4 sm:px-6 pt-4 sm:pt-5 pb-3.5 sm:pb-4 border-b border-tone/[0.08] flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-muted">{eyebrow}</div>
            <h2 className="text-base font-semibold text-ink truncate mt-0.5">{heading}</h2>
            {subtitle && <p className="text-xs text-ink-secondary mt-0.5">{subtitle}</p>}
            {onEditImages && (
              <button
                type="button"
                disabled={saving}
                onClick={onEditImages}
                className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-ink-secondary hover:text-ink underline-offset-2 hover:underline cursor-pointer disabled:opacity-50"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                Edit images…
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label="Close metadata editor"
            className="p-1.5 rounded-lg text-ink-secondary hover:text-ink hover:bg-elevated transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {error && (
            <div role="alert" className="rounded-lg bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-xs text-danger">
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
                  <div className="flex items-center justify-between gap-2 mb-1.5">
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
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold border transition-colors cursor-pointer ${
                        isLocked
                          ? 'bg-accent border-accent text-on-accent'
                          : 'bg-transparent border-tone/12 text-ink-muted hover:text-ink hover:border-tone/30'
                      }`}
                    >
                      {isLocked ? <Lock className="w-3 h-3" /> : <LockOpen className="w-3 h-3" />}
                      {isLocked ? 'Locked' : 'Unlocked'}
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
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5" aria-label={`Existing ${f.label.toLowerCase()}`}>
                        <span className="text-[11px] text-ink-muted">{token ? 'Matching:' : 'In this library:'}</span>
                        {matches.map((m) => (
                          <button
                            key={m}
                            type="button"
                            // Keep focus in the input so the list stays open for the next pick.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => setValue(f.key, applyListSuggestion(values[f.key], m))}
                            className="rounded-full border border-tone/12 hover:border-tone/30 bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                  {fieldError ? (
                    <p className="mt-1 text-[11px] text-danger">{fieldError}</p>
                  ) : isLocked && f.unlockNote ? (
                    <p className="mt-1 text-[11px] text-ink-muted">{f.unlockNote}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="px-4 sm:px-6 py-3.5 border-t border-tone/[0.08] flex items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] text-ink-muted tabular-nums">
            {lockList.length === 0
              ? 'Nothing locked: scans may replace every field.'
              : lockList.length === 1
                ? '1 locked field keeps its value through scans, refreshes and re-matches.'
                : `${lockList.length} locked fields keep their values through scans, refreshes and re-matches.`}
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-elevated transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !dirty || hasErrors}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-xs px-4 py-2 transition-colors cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Save
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
