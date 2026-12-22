import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { Check, Copy, Link2, Plus, Trash2, X } from 'lucide-react';
import { api, ApiError, type Invite, type Library } from '../../lib/api';
import { copyText } from '../../lib/clipboard';
import { formatServerError } from '../../lib/errorMessage';
import { CompactRowsSkeleton } from '../LoadingSkeleton';
import { FormDialog } from './FormDialog';
import { formatExactDateTime, formatRelativeExpiry } from './maintenanceFormat';
import { PANEL, StaleNote, StatusDot, SwitchRow, TEXT_LINK, TONAL_PILL } from './ui';

interface Props {
  invites: Invite[];
  loading?: boolean;
  /** The list couldn't be read just now; `invites` may still hold what was read earlier. */
  failed?: boolean;
  libraries: Library[];
  publicUrl?: string;
  addOpen?: boolean;
  onOpenAdd?: () => void;
  onCloseAdd?: () => void;
  addTriggerRef?: RefObject<HTMLButtonElement | null>;
  onChanged: () => void;
}

function inviteStatusLabel(status: Invite['status']): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'exhausted':
      return 'Used up';
    case 'revoked':
      return 'Revoked';
    case 'expired':
      return 'Expired';
    default:
      return status;
  }
}

export function ConsoleInvites({
  invites,
  loading = false,
  failed = false,
  libraries,
  publicUrl,
  addOpen = false,
  onOpenAdd,
  onCloseAdd,
  addTriggerRef,
  onChanged,
}: Props) {
  const [label, setLabel] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [maxUses, setMaxUses] = useState('1');
  const [expiresHours, setExpiresHours] = useState(72);
  const [allLibs, setAllLibs] = useState(true);
  const [libIds, setLibIds] = useState<string[]>([]);
  const [requireTOTP, setRequireTOTP] = useState(false);
  const [creating, setCreating] = useState(false);
  const [maxUsesErr, setMaxUsesErr] = useState('');
  const [createErr, setCreateErr] = useState('');
  const labelInputRef = useRef<HTMLInputElement>(null);

  const [createdLink, setCreatedLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const linkInputRef = useRef<HTMLInputElement>(null);

  const [clearing, setClearing] = useState(false);
  const [listErr, setListErr] = useState('');
  const [rowErr, setRowErr] = useState<{ id: string; message: string } | null>(null);

  function toggleLib(id: string) {
    setLibIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function resetAddForm() {
    setLabel('');
    setRole('member');
    setMaxUses('1');
    setExpiresHours(72);
    setAllLibs(true);
    setLibIds([]);
    setRequireTOTP(false);
    setMaxUsesErr('');
    setCreateErr('');
  }

  const addDirty =
    label.trim() !== '' ||
    role !== 'member' ||
    maxUses.trim() !== '1' ||
    expiresHours !== 72 ||
    !allLibs ||
    libIds.length > 0 ||
    requireTOTP;

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    const parsedUses = Number.parseInt(maxUses.trim(), 10);
    if (!Number.isFinite(parsedUses) || parsedUses < 1 || parsedUses > 100) {
      setMaxUsesErr('Enter a number between 1 and 100.');
      return;
    }
    setMaxUsesErr('');
    setCreateErr('');
    setCreating(true);
    try {
      const res = await api.createInvite({
        label: label.trim() || undefined,
        role,
        all_libraries: role === 'admin' ? true : allLibs,
        library_ids: role === 'admin' || allLibs ? undefined : libIds,
        require_totp: requireTOTP,
        max_uses: parsedUses,
        expires_in_hours: expiresHours,
      });
      const baseOrigin = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');
      const invitePath = res.knock_path || res.invite_path || `/invite/${res.token}`;
      setCreatedLink(`${baseOrigin}${invitePath.startsWith('/') ? invitePath : `/${invitePath}`}`);
      setCopied(false);
      setCopyFailed(false);
      resetAddForm();
      onCloseAdd?.();
      onChanged();
    } catch (error) {
      setCreateErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t create this invite link.')
          : 'Couldn’t create this invite link.',
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleCopy() {
    if (!createdLink) return;
    if (await copyText(createdLink)) {
      setCopyFailed(false);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      return;
    }
    setCopyFailed(true);
    linkInputRef.current?.focus();
    linkInputRef.current?.select();
  }

  const inactiveCount = invites.filter((inv) => inv.status !== 'active').length;

  async function handleRevoke(id: string) {
    setRowErr(null);
    try {
      await api.revokeInvite(id);
      onChanged();
    } catch (error) {
      setRowErr({
        id,
        message:
          error instanceof ApiError
            ? formatServerError(error.message, 'Couldn’t revoke this invite.')
            : 'Couldn’t revoke this invite.',
      });
    }
  }

  async function handleClearInactive() {
    if (clearing || inactiveCount === 0) return;
    setClearing(true);
    setListErr('');
    try {
      await api.clearInactiveInvites();
      onChanged();
    } catch (error) {
      setListErr(
        error instanceof ApiError
          ? formatServerError(error.message, 'Couldn’t clear inactive invites.')
          : 'Couldn’t clear inactive invites.',
      );
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Newly created one-time link banner */}
      {createdLink && (
        <div role="status" className="rounded-[24px] bg-healthy/10 border border-healthy/30 p-5 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-healthy">Invite link ready</div>
              <p className="text-[13px] text-ink-secondary mt-0.5">
                Copy and share this link now — the full link is only shown once.
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss invite link"
              onClick={() => setCreatedLink('')}
              className="inline-flex items-center justify-center w-9 h-9 -mr-1.5 -mt-1 rounded-full text-ink-secondary hover:text-ink hover:bg-tone/10 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              readOnly
              ref={linkInputRef}
              value={createdLink}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-[200px] rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm font-mono text-ink"
            />
            <button type="button" onClick={handleCopy} className={TONAL_PILL}>
              {copied ? <Check className="w-4 h-4 text-healthy" /> : <Copy className="w-4 h-4" />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
          {copyFailed && (
            <div className="text-xs text-ink-secondary">
              Your browser blocked copying. The link is selected — press Ctrl+C (⌘C on Mac) to copy it.
            </div>
          )}
        </div>
      )}

      {/* Existing Invite Links (first) */}
      <div className={`${PANEL} p-5 sm:p-6`}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-2">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">
            {(loading || failed) && invites.length === 0 ? 'Invite links' : `Invite links (${invites.length})`}
          </h2>
          {inactiveCount > 0 && (
            <button
              type="button"
              disabled={clearing}
              onClick={handleClearInactive}
              className={TONAL_PILL}
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              {clearing ? 'Clearing…' : `Clear inactive (${inactiveCount})`}
            </button>
          )}
        </div>

        {listErr && (
          <div className="mb-3 rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2 text-sm text-danger">
            {listErr}
          </div>
        )}

        {failed && invites.length > 0 && <StaleNote what="these links" onRetry={onChanged} />}
        {failed && invites.length === 0 ? (
          <p role="alert" className="py-8 text-center text-sm text-ink-secondary">
            Couldn’t load the invite links.{' '}
            <button type="button" onClick={onChanged} className={TEXT_LINK}>
              Try again
            </button>
          </p>
        ) : loading && invites.length === 0 ? (
          <CompactRowsSkeleton count={3} />
        ) : invites.length === 0 ? (
          <div className="py-8 text-center space-y-3">
            <p className="text-sm text-ink-secondary">
              No invite links yet. Create one so someone can pick their own username and password.
            </p>
            {onOpenAdd && (
              <button
                type="button"
                onClick={onOpenAdd}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                Create invite
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.08]">
            {invites.map((inv) => {
              const dotTone =
                inv.status === 'active'
                  ? 'healthy'
                  : inv.status === 'revoked'
                    ? 'danger'
                    : inv.status === 'expired'
                      ? 'warning'
                      : 'idle';
              const statusClass =
                inv.status === 'active'
                  ? 'bg-healthy/15 text-healthy'
                  : inv.status === 'exhausted'
                    ? 'bg-tone/[0.08] text-ink-secondary'
                    : inv.status === 'revoked'
                      ? 'bg-danger/15 text-danger'
                      : 'bg-warning/15 text-warning';
              return (
                <div key={inv.id} className="py-4 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <span className="mt-1.5">
                        <StatusDot tone={dotTone} />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[15px] font-semibold text-ink">
                            {inv.label || `Invite ${inv.token_prefix}…`}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${statusClass}`}>
                            {inviteStatusLabel(inv.status)}
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                            {inv.role === 'admin' ? 'Admin' : 'Member'}
                          </span>
                          {inv.require_totp && (
                            <span className="px-2 py-0.5 rounded-full bg-healthy/15 text-xs font-medium text-healthy">
                              Two-step sign-in required
                            </span>
                          )}
                        </div>
                        <div className="text-[13px] tabular-nums text-ink-secondary mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                          <span>
                            Used {inv.use_count} of {inv.max_uses}
                          </span>
                          <span>·</span>
                          <span>
                            {inv.all_libraries
                              ? 'All libraries'
                              : `${inv.library_ids.length} ${inv.library_ids.length === 1 ? 'library' : 'libraries'}`}
                          </span>
                          <span>·</span>
                          <time
                            dateTime={inv.expires_at}
                            title={formatExactDateTime(inv.expires_at)}
                          >
                            <span aria-hidden="true">{formatRelativeExpiry(inv.expires_at)}</span>
                            <span className="sr-only">
                              {formatRelativeExpiry(inv.expires_at)} ({formatExactDateTime(inv.expires_at)})
                            </span>
                          </time>
                          <span>·</span>
                          <span className="font-mono text-xs">{inv.token_prefix}…</span>
                        </div>
                      </div>
                    </div>

                    {inv.status === 'active' && (
                      <button
                        type="button"
                        onClick={() => handleRevoke(inv.id)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:text-danger hover:bg-danger/10 text-sm font-medium text-ink-secondary px-4 transition-colors cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 shrink-0 self-start sm:self-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Revoke
                      </button>
                    )}
                  </div>

                  {rowErr?.id === inv.id && (
                    <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                      {rowErr.message}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Invite Form Dialog */}
      <FormDialog
        open={addOpen}
        title="Create invite"
        description="Creates a time-limited link so someone can choose their own username and password."
        dirty={addDirty}
        busy={creating}
        initialFocusRef={labelInputRef}
        returnFocusRef={addTriggerRef}
        onClose={() => onCloseAdd?.()}
        onDiscard={() => {
          resetAddForm();
          onCloseAdd?.();
        }}
      >
        {({ requestClose }) => (
        <form onSubmit={handleCreate} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="add-invite-label" className="block text-[13px] font-medium text-ink">
              Note (optional)
            </label>
            <input
              ref={labelInputRef}
              id="add-invite-label"
              type="text"
              placeholder="e.g. For Alex"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="add-invite-role" className="block text-[13px] font-medium text-ink">
                Role
              </label>
              <select
                id="add-invite-role"
                value={role}
                onChange={(e) => setRole(e.target.value as 'member' | 'admin')}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="add-invite-uses" className="block text-[13px] font-medium text-ink">
                Max uses
              </label>
              <input
                id="add-invite-uses"
                type="number"
                min={1}
                max={100}
                inputMode="numeric"
                aria-invalid={Boolean(maxUsesErr)}
                aria-describedby={maxUsesErr ? 'add-invite-uses-err' : undefined}
                value={maxUses}
                onChange={(e) => {
                  setMaxUses(e.target.value);
                  if (maxUsesErr) setMaxUsesErr('');
                }}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm tabular-nums text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
              {maxUsesErr && (
                <p id="add-invite-uses-err" className="text-xs text-danger">
                  {maxUsesErr}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="add-invite-expires" className="block text-[13px] font-medium text-ink">
                Expires after
              </label>
              <select
                id="add-invite-expires"
                value={expiresHours}
                onChange={(e) => setExpiresHours(Number(e.target.value))}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <option value={24}>24 hours</option>
                <option value={72}>3 days</option>
                <option value={168}>7 days</option>
                <option value={720}>30 days</option>
              </select>
            </div>
          </div>

          <div className="divide-y divide-tone/[0.06] border-t border-tone/[0.06]">
            <SwitchRow
              label="Require two-step sign-in"
              description="They set up an authenticator app when they create their account."
              checked={requireTOTP}
              onChange={setRequireTOTP}
            />
            {role === 'member' && libraries.length > 0 && (
              <SwitchRow label="Access to all libraries" checked={allLibs} onChange={setAllLibs}>
                {!allLibs && (
                  <div className="flex flex-wrap items-center gap-2 mt-3">
                    {libraries.map((lib) => (
                      <label
                        key={lib.id}
                        className="inline-flex items-center gap-2 px-3.5 h-10 rounded-full bg-tone/[0.06] hover:bg-tone/[0.1] text-sm text-ink cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={libIds.includes(lib.id)}
                          onChange={() => toggleLib(lib.id)}
                          className="accent-accent"
                        />
                        {lib.name}
                      </label>
                    ))}
                  </div>
                )}
              </SwitchRow>
            )}
          </div>

          {createErr && (
            <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
              {createErr}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-tone/[0.08]">
            <button
              type="button"
              disabled={creating}
              onClick={requestClose}
              className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm h-11 px-5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <Link2 className="w-4 h-4" aria-hidden="true" />
              {creating ? 'Creating…' : 'Create link'}
            </button>
          </div>
        </form>
        )}
      </FormDialog>
    </div>
  );
}
