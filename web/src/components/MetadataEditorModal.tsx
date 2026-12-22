import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ImageIcon, Loader2, Lock, Plus, Trash2, X } from 'lucide-react';
import type { CastEdit } from '../lib/api';
import { formatServerError } from '../lib/errorMessage';
import { joinLabels, keepSummary, keptKeys, lostChanges } from '../lib/keptFields';
import { guardLeave } from '../lib/leaveGuard';
import { useDialogFocus } from '../lib/useDialogFocus';
import { useWarnBeforeUnload } from '../lib/useWarnBeforeUnload';
import { ConfirmDialog } from './ConfirmDialog';
import { FormError } from './FormField';

export type MetadataFieldKind = 'text' | 'textarea' | 'year' | 'rating' | 'date' | 'list' | 'cast';

export interface MetadataFieldDef<K extends string> {
  key: K;
  label: string;
  kind: MetadataFieldKind;
  placeholder?: string;
  /** Extra line shown under the field once it is no longer kept (what saving that does). */
  releaseNote?: string;
}

interface Props<K extends string> {
  heading: string;
  /** What is being edited, for sentences about it. */
  noun: 'film' | 'episode' | 'series' | 'title';
  /** What is under More, in a few words. */
  moreHint: string;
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

/** The fields people change most; the rest open under More. */
const MAIN_FIELDS = ['title', 'tagline', 'overview', 'year', 'content_rating'];

const inputClass =
  'w-full min-h-12 rounded-xl bg-canvas border border-tone/12 px-3.5 py-2.5 text-base sm:text-[15px] text-ink placeholder:text-ink-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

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
      {rows.length === 0 && <p className="text-sm text-ink-secondary">No one yet.</p>}
      <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-1.5">
            <input
              type="text"
              aria-label={`Cast member ${i + 1} name`}
              value={r.name}
              placeholder="Name"
              onChange={(e) => set(rows.map((x, k) => (k === i ? { ...x, name: e.target.value } : x)))}
              className={`${inputClass} flex-1 basis-[40%] sm:basis-0 min-w-0`}
            />
            <input
              type="text"
              aria-label={`Cast member ${i + 1} role`}
              value={r.role ?? ''}
              placeholder="Role"
              onChange={(e) => set(rows.map((x, k) => (k === i ? { ...x, role: e.target.value } : x)))}
              className={`${inputClass} flex-1 basis-[40%] sm:basis-0 min-w-0`}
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
        Add someone
      </button>
      <p className="text-[13px] text-ink-secondary">Photos stay with anyone whose name you don’t change.</p>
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
  if (required && !v) return `${label} can’t be empty.`;
  if (!v) return '';
  switch (kind) {
    case 'year': {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1880 || n > 2200) return 'Type a year between 1880 and 2200.';
      return '';
    }
    case 'rating': {
      const n = Number(v);
      if (Number.isNaN(n) || n < 0 || n > 10) return 'Type a number from 0 to 10.';
      return '';
    }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? '' : 'Type the date as year-month-day, such as 2017-10-04.';
    default:
      return '';
  }
}

/**
 * Edit details. Changing a field keeps it: scans, refreshes and a new match leave it alone (the
 * server calls this `locked_fields`). A kept field says so, and pressing "Kept" hands it back to
 * Lune. A changed series field stays kept until the change is undone, because a series only shows
 * a change while it is kept. A field can also be kept without changing it, with the Keep button
 * that shows while the field is in use. Closing with unsaved changes asks first.
 */
export function MetadataEditorModal<K extends string>({
  heading,
  noun,
  moreHint,
  fields,
  initial,
  initialLocked,
  onSave,
  onClose,
  onEditImages,
  suggestions,
}: Props<K>) {
  const panelRef = useRef<HTMLFormElement>(null);
  const [values, setValues] = useState<Record<K, string>>(initial);
  const [chosen, setChosen] = useState<Set<K>>(() => new Set(initialLocked));
  const [lockTouched, setLockTouched] = useState<Set<K>>(() => new Set());
  const [checked, setChecked] = useState<Set<K>>(() => new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [focusedList, setFocusedList] = useState<K | null>(null);
  // What to do once they choose, while asking whether to leave without saving.
  const [leaving, setLeaving] = useState<{ leave: () => void; stay?: () => void } | null>(null);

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

  // A change to a series only shows while it is kept, so there it can't be handed back with one.
  const changesStayKept = noun === 'series';
  const locked = keptKeys(chosen, Object.keys(changed) as K[], changesStayKept);
  const lockList = fields.map((f) => f.key).filter((k) => locked.has(k));
  const isNewlyKept = (f: MetadataFieldDef<K>) => locked.has(f.key) && !initialLocked.includes(f.key);
  const isReleased = (f: MetadataFieldDef<K>) => !locked.has(f.key) && initialLocked.includes(f.key);
  const touched = fields.filter((f) => f.key in changed || isNewlyKept(f) || isReleased(f));
  const dirty = touched.length > 0;

  const fieldErrors = useMemo(() => {
    const out: Partial<Record<K, string>> = {};
    for (const f of fields) {
      const msg = validate(f.kind, f.label, values[f.key], f.key === 'title');
      if (msg) out[f.key] = msg;
    }
    return out;
  }, [fields, values]);

  const mainFields = MAIN_FIELDS.flatMap((key) => fields.filter((f) => f.key === key));
  const moreFields = fields.filter((f) => !MAIN_FIELDS.includes(f.key));
  const keptInMore = moreFields.filter((f) => locked.has(f.key));

  /** Runs `then` (closing, or going to the images), asking first if something would be lost. */
  function leave(then: () => void) {
    if (saving) return;
    if (dirty) setLeaving({ leave: then });
    else then();
  }

  useDialogFocus(panelRef, { onClose: () => leave(onClose), closeOnEscape: !saving });

  const savingRef = useRef(saving);
  savingRef.current = saving;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  // Everything else that leaves the page asks too: the browser's Back button, search, links.
  // Reloading or closing the tab gets the browser's own warning.
  useWarnBeforeUnload(dirty);
  useEffect(() => {
    if (!dirty) return;
    return guardLeave((leavePage, stay) => {
      if (savingRef.current) {
        stay();
        return;
      }
      setLeaving({
        leave: () => {
          onCloseRef.current();
          leavePage();
        },
        stay,
      });
    });
  }, [dirty]);

  function keepEditing() {
    setLeaving(null);
    leaving?.stay?.();
  }

  function setValue(key: K, v: string) {
    setValues((cur) => ({ ...cur, [key]: v }));
    // Changing a field keeps it, unless they already chose for this field themselves.
    if (!lockTouched.has(key)) {
      setChosen((cur) => {
        const next = new Set(cur);
        if (norm(key, v) !== norm(key, initial[key])) next.add(key);
        else if (!initialLocked.includes(key)) next.delete(key);
        return next;
      });
    }
  }

  function toggleLock(key: K) {
    setLockTouched((cur) => new Set(cur).add(key));
    setChosen((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (saving || !dirty) return;
    const wrong = [...mainFields, ...moreFields].find((f) => fieldErrors[f.key]);
    if (wrong) {
      setChecked(new Set(fields.map((f) => f.key)));
      if (!MAIN_FIELDS.includes(wrong.key)) setMoreOpen(true);
      requestAnimationFrame(() => document.getElementById(`meta-${wrong.key}`)?.focus());
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(changed, lockList);
      onClose();
    } catch (err) {
      setError(formatServerError(err, 'Couldn’t save your changes. Try again.'));
      setSaving(false);
    }
  }

  function renderField(f: MetadataFieldDef<K>) {
    const isKept = locked.has(f.key);
    const fieldError = checked.has(f.key) ? fieldErrors[f.key] : undefined;
    const wide = f.kind === 'textarea' || f.kind === 'list' || f.kind === 'cast' || f.key === 'title' || f.key === 'tagline';
    const id = `meta-${f.key}`;
    const note = fieldError ?? (isReleased(f) ? f.releaseNote : undefined);
    const common = {
      id,
      value: values[f.key],
      'aria-invalid': fieldError ? true : undefined,
      'aria-describedby': note ? `${id}-note` : undefined,
    };
    const check = () => setChecked((cur) => new Set(cur).add(f.key));
    return (
      <div key={f.key} className={`group/field min-w-0 ${wide ? 'col-span-2' : ''}`}>
        <div className="flex items-center justify-between gap-2 mb-1.5 h-5">
          <label htmlFor={f.kind === 'cast' ? undefined : id} className="text-[13px] font-medium text-ink-secondary">
            {f.label}
          </label>
          {changesStayKept && f.key in changed ? (
            <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              Kept
            </span>
          ) : (
            <button
              type="button"
              onClick={() => toggleLock(f.key)}
              aria-label={`${isKept ? 'Kept' : 'Keep'}: ${f.label}`}
              title={
                isKept
                  ? 'Lune leaves this as it is. Press to let Lune update it again.'
                  : 'Press to stop Lune changing this.'
              }
              className={`inline-flex items-center justify-center gap-1.5 h-11 min-w-11 px-3 -mr-3 rounded-full text-[13px] font-medium transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tone/55 ${
                isKept
                  ? 'text-ink'
                  : 'text-ink-secondary hover:text-ink opacity-0 group-hover/field:opacity-100 group-focus-within/field:opacity-100'
              }`}
            >
              {isKept && <Lock className="w-3.5 h-3.5" aria-hidden="true" />}
              {isKept ? 'Kept' : 'Keep'}
            </button>
          )}
        </div>
        {f.kind === 'cast' ? (
          <CastEditor id={id} value={values[f.key]} onChange={(v) => setValue(f.key, v)} />
        ) : f.kind === 'textarea' ? (
          <textarea
            {...common}
            rows={5}
            placeholder={f.placeholder}
            onChange={(e) => setValue(f.key, e.target.value)}
            className={`${inputClass} resize-y leading-normal`}
          />
        ) : (
          <input
            {...common}
            type="text"
            autoComplete="off"
            inputMode={f.kind === 'year' ? 'numeric' : f.kind === 'rating' ? 'decimal' : undefined}
            placeholder={f.placeholder ?? (f.kind === 'list' ? 'Put a comma between each one' : undefined)}
            onChange={(e) => setValue(f.key, e.target.value)}
            onFocus={() => f.kind === 'list' && setFocusedList(f.key)}
            onBlur={() => {
              check();
              setFocusedList((cur) => (cur === f.key ? null : cur));
            }}
            className={`${inputClass} ${f.kind === 'year' || f.kind === 'rating' || f.kind === 'date' ? 'tabular-nums' : ''} aria-invalid:border-danger/60`}
          />
        )}
        {f.kind === 'list' && focusedList === f.key && (suggestions?.[f.key]?.length ?? 0) > 0 && (() => {
          const { token, matches } = listSuggestions(values[f.key], suggestions?.[f.key] ?? []);
          if (matches.length === 0) return null;
          return (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label={`Existing ${f.label.toLowerCase()}`}>
              <span className="text-[13px] text-ink-secondary">{token ? 'Already used:' : 'In this library:'}</span>
              {matches.map((m) => (
                <button
                  key={m}
                  type="button"
                  // Keep focus in the input so the list stays open for the next pick.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setValue(f.key, applyListSuggestion(values[f.key], m))}
                  className="h-11 px-3.5 rounded-full border border-tone/12 hover:border-tone/30 bg-canvas text-[13px] font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {m}
                </button>
              ))}
            </div>
          );
        })()}
        <div id={`${id}-note`}>
          {fieldError ? (
            <FormError className="mt-1.5 text-[13px]!">{fieldError}</FormError>
          ) : (
            note && <p className="mt-1.5 text-[13px] text-ink-secondary leading-snug">{note}</p>
          )}
        </div>
      </div>
    );
  }

  const summary = keepSummary(
    {
      keeping: fields.filter(isNewlyKept).map((f) => f.label),
      releasing: fields.filter(isReleased).map((f) => f.label),
      unprotected: fields.filter((f) => f.key in changed && !locked.has(f.key)).map((f) => f.label),
    },
    noun,
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => leave(onClose)}
    >
      <form
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="metadata-editor-title"
        noValidate
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-auto sm:max-h-[90dvh] sm:max-w-[680px] flex flex-col sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden focus:outline-none"
      >
        <header className="px-4 sm:px-6 pt-[max(1.25rem,env(safe-area-inset-top))] sm:pt-6 pb-4 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h2 id="metadata-editor-title" className="text-xl font-semibold tracking-[-0.02em] text-ink">
              Edit details
            </h2>
            <p className="text-[13px] text-ink-secondary truncate mt-0.5">{heading}</p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {onEditImages && (
              <button
                type="button"
                aria-disabled={saving || undefined}
                onClick={() => leave(onEditImages)}
                className="inline-flex items-center gap-2 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <ImageIcon className="w-4 h-4" aria-hidden="true" />
                Images
              </button>
            )}
            <button
              type="button"
              aria-disabled={saving || undefined}
              onClick={() => leave(onClose)}
              aria-label="Close"
              className="w-11 h-11 -mr-2.5 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer aria-disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 pt-1 pb-3">
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">{mainFields.map(renderField)}</div>
          {moreFields.length > 0 && (
            <div className="mt-[18px] border-t border-tone/[0.08]">
              <button
                type="button"
                aria-expanded={moreOpen}
                aria-controls="metadata-editor-more"
                onClick={() => setMoreOpen((v) => !v)}
                className="w-full flex items-center justify-between gap-4 py-4 text-left rounded-xl cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tone/55"
              >
                <span className="min-w-0">
                  <span className="block text-[15px] font-semibold text-ink">More</span>
                  <span className="block mt-0.5 text-[13px] text-ink-secondary">{moreHint}</span>
                  {!moreOpen && keptInMore.length > 0 && (
                    <span className="mt-1 flex items-center gap-1.5 text-[13px] text-ink">
                      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Kept: {joinLabels(keptInMore.map((f) => f.label))}
                    </span>
                  )}
                </span>
                <ChevronDown
                  className={`w-5 h-5 shrink-0 text-ink-secondary transition-transform motion-reduce:transition-none ${moreOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              <div id="metadata-editor-more" hidden={!moreOpen} className="pt-1 pb-3">
                <div className="grid grid-cols-2 gap-x-3 gap-y-4">{moreFields.map(renderField)}</div>
              </div>
            </div>
          )}
        </div>

        <footer className="px-4 sm:px-6 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-tone/[0.08] shrink-0">
          <FormError className="mb-3">{error}</FormError>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <p role="status" className="flex-1 basis-[150px] text-[13px] text-ink-secondary leading-snug">
              {summary}
            </p>
            <div className="flex items-center gap-2 ml-auto shrink-0">
              <button
                type="button"
                aria-disabled={saving || undefined}
                onClick={() => leave(onClose)}
                className="h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer aria-disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                Cancel
              </button>
              <button
                type="submit"
                aria-disabled={saving || !dirty || undefined}
                className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-accent hover:bg-accent-hover aria-disabled:opacity-50 aria-disabled:cursor-default text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                {saving && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </footer>
      </form>

      <div onClick={(e) => e.stopPropagation()}>
        <ConfirmDialog
          open={leaving !== null}
          title="Leave without saving?"
          description={lostChanges(touched.map((f) => f.label))}
          confirmLabel="Keep editing"
          cancelLabel="Leave"
          onConfirm={keepEditing}
          onClose={keepEditing}
          onCancel={() => leaving?.leave()}
        />
      </div>
    </div>
  );
}
