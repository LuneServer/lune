import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  ArrowLeftRight,
  Ban,
  Check,
  CheckCircle,
  Copy,
  KeyRound,
  Laptop,
  Link2,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Tv,
  UserPlus,
} from 'lucide-react';
import {
  api,
  ApiError,
  type AdminUser,
  type AirlockPairWindow,
  type Library,
  type SessionInfo,
} from '../../lib/api';
import { QUALITY_LADDER, formatMbps } from '../../lib/autoQuality';
import { copyText } from '../../lib/clipboard';
import { formatServerError } from '../../lib/errorMessage';
import { registerMenuTrigger } from '../../lib/useDialogFocus';
import { ConfirmDialog } from '../ConfirmDialog';
import { CompactRowsSkeleton } from '../LoadingSkeleton';
import { ProfileAvatar } from '../ProfileAvatar';
import { WatchStateImportModal } from '../WatchStateImportModal';
import { FormDialog } from './FormDialog';
import { ImportServersCard } from './ImportServersCard';
import { PANEL, SwitchRow, TONAL_PILL } from './ui';

const CONTENT_RATINGS: { value: string; label: string }[] = [
  { value: '', label: 'Unrestricted' },
  { value: 'G', label: 'G (all ages)' },
  { value: 'PG', label: 'PG' },
  { value: 'PG-13', label: 'PG-13' },
  { value: 'R', label: 'R' },
  { value: 'NC-17', label: 'NC-17' },
];

const REMOTE_CAPS: { value: number; label: string }[] = [
  { value: 0, label: 'No limit' },
  ...QUALITY_LADDER.map((r) => ({ value: r.maxBitrate ?? 0, label: r.label })),
];

interface Props {
  currentUserId: string;
  users: AdminUser[];
  loading?: boolean;
  libraries: Library[];
  publicUrl?: string;
  addOpen?: boolean;
  onCloseAdd?: () => void;
  addTriggerRef?: RefObject<HTMLButtonElement | null>;
  onChanged: () => void;
}

export function ConsoleUsers({
  currentUserId,
  users,
  loading = false,
  libraries,
  publicUrl,
  addOpen = false,
  onCloseAdd,
  addTriggerRef,
  onChanged,
}: Props) {
  // Add user dialog state
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'member' | 'admin'>('member');
  const [newAllLibs, setNewAllLibs] = useState(true);
  const [newLibIds, setNewLibIds] = useState<string[]>([]);
  const [newRequireTOTP, setNewRequireTOTP] = useState(false);
  const [newMaxRating, setNewMaxRating] = useState('');
  const [newIsKids, setNewIsKids] = useState(false);
  const [newHouseholdVisible, setNewHouseholdVisible] = useState(true);
  const [creating, setCreating] = useState(false);
  const [usernameErr, setUsernameErr] = useState('');
  const [passwordErr, setPasswordErr] = useState('');
  const [createErr, setCreateErr] = useState('');
  const usernameInputRef = useRef<HTMLInputElement>(null);

  // Per-row action menu & delete confirm
  const [menuFor, setMenuFor] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuPanelRef = useRef<HTMLDivElement>(null);
  const [rowErr, setRowErr] = useState<{ userId: string; message: string } | null>(null);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<AdminUser | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');

  // Inline Edit panel
  const [editUserId, setEditUserId] = useState('');
  const [editDisplay, setEditDisplay] = useState('');
  const [editRole, setEditRole] = useState<'member' | 'admin'>('member');
  const [editAllLibs, setEditAllLibs] = useState(true);
  const [editLibIds, setEditLibIds] = useState<string[]>([]);
  const [editCanRequest, setEditCanRequest] = useState(true);
  const [editAutoApprove, setEditAutoApprove] = useState(false);
  const [editRequireTOTP, setEditRequireTOTP] = useState(false);
  const [editMaxRating, setEditMaxRating] = useState('');
  const [editIsKids, setEditIsKids] = useState(false);
  const [editHouseholdVisible, setEditHouseholdVisible] = useState(true);
  const [editRemoteCap, setEditRemoteCap] = useState(0);
  const [editDisplayErr, setEditDisplayErr] = useState('');
  const [editErr, setEditErr] = useState('');

  const [importTarget, setImportTarget] = useState<AdminUser | null>(null);

  // Inline Reset password panel
  const [resetUserId, setResetUserId] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetErr, setResetErr] = useState('');

  // Inline Sessions panel
  const [sessionsUserId, setSessionsUserId] = useState('');
  const [userSessions, setUserSessions] = useState<SessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionsErr, setSessionsErr] = useState('');

  // Airlock per-user device admission panel
  const [airlockActive, setAirlockActive] = useState(false);
  const [admitUserId, setAdmitUserId] = useState('');
  const [admitBusy, setAdmitBusy] = useState(false);
  const [admitTTL, setAdmitTTL] = useState(5);
  const [admitPair, setAdmitPair] = useState<AirlockPairWindow | null>(null);
  const [admitKnock, setAdmitKnock] = useState('');
  const [admitCopied, setAdmitCopied] = useState(false);
  const [admitErr, setAdmitErr] = useState('');

  useEffect(() => {
    api
      .getAirlockStatus()
      .then((st) => setAirlockActive(Boolean(st.active)))
      .catch(() => setAirlockActive(false));
  }, []);

  useEffect(() => {
    if (!menuFor) return;
    registerMenuTrigger(menuPanelRef.current, menuButtonRef.current);
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuFor('');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuFor('');
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuFor]);

  function resetAddForm() {
    setNewUsername('');
    setNewDisplay('');
    setNewPassword('');
    setNewRole('member');
    setNewAllLibs(true);
    setNewLibIds([]);
    setNewRequireTOTP(false);
    setNewMaxRating('');
    setNewIsKids(false);
    setNewHouseholdVisible(true);
    setUsernameErr('');
    setPasswordErr('');
    setCreateErr('');
  }

  const addDirty =
    newUsername.trim() !== '' ||
    newDisplay.trim() !== '' ||
    newPassword !== '' ||
    newRole !== 'member' ||
    !newAllLibs ||
    newLibIds.length > 0 ||
    newRequireTOTP ||
    newMaxRating !== '' ||
    newIsKids ||
    !newHouseholdVisible;

  function toggleLib(list: string[], id: string): string[] {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  async function handleAdminPairUser(u: AdminUser) {
    setAdmitErr('');
    setAdmitBusy(true);
    setAdmitKnock('');
    try {
      const win = await api.adminOpenAirlockPair({
        user_id: u.id,
        label: `${u.display_name || u.username}'s TV`,
        ttl_minutes: admitTTL,
      });
      setAdmitPair(win);
    } catch (err) {
      setAdmitErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t open a pairing code.') : 'Couldn’t open a pairing code.',
      );
    } finally {
      setAdmitBusy(false);
    }
  }

  async function handleAdminKnockUser(u: AdminUser) {
    setAdmitErr('');
    setAdmitBusy(true);
    setAdmitPair(null);
    setAdmitCopied(false);
    try {
      const res = await api.adminCreateAirlockKnock({
        user_id: u.id,
        label: `${u.display_name || u.username}'s Browser`,
        expires_in_hours: 24,
        max_uses: 1,
      });
      const base = (publicUrl?.trim() || window.location.origin).replace(/\/+$/, '');
      setAdmitKnock(`${base}${res.knock_path}`);
    } catch (err) {
      setAdmitErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t create a browser link.') : 'Couldn’t create a browser link.',
      );
    } finally {
      setAdmitBusy(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    let invalid = false;
    if (!newUsername.trim()) {
      setUsernameErr('Enter a username.');
      invalid = true;
    } else {
      setUsernameErr('');
    }
    if (newPassword.length < 8) {
      setPasswordErr('Password must be at least 8 characters.');
      invalid = true;
    } else {
      setPasswordErr('');
    }
    if (invalid) return;

    setCreateErr('');
    setCreating(true);
    try {
      await api.createUser({
        username: newUsername.trim(),
        display_name: newDisplay.trim() || undefined,
        password: newPassword,
        role: newRole,
        all_libraries: newRole === 'admin' ? true : newAllLibs,
        library_ids: newRole === 'admin' || newAllLibs ? undefined : newLibIds,
        totp_required: newRequireTOTP,
        max_content_rating: newRole === 'admin' ? '' : newMaxRating,
        is_kids: newRole === 'admin' ? false : newIsKids,
        household_visible: newHouseholdVisible,
      });
      resetAddForm();
      onCloseAdd?.();
      onChanged();
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? formatServerError(err.message, 'Couldn’t add this user.')
          : 'Couldn’t add this user.';
      if (/username|already exists|taken/i.test(msg)) setUsernameErr(msg);
      else if (/password/i.test(msg)) setPasswordErr(msg);
      else setCreateErr(msg);
    } finally {
      setCreating(false);
    }
  }

  function openEdit(u: AdminUser) {
    if (editUserId === u.id) {
      setEditUserId('');
      return;
    }
    setResetUserId('');
    setSessionsUserId('');
    setAdmitUserId('');
    setEditDisplayErr('');
    setEditErr('');
    setEditUserId(u.id);
    setEditDisplay(u.display_name);
    setEditRole(u.role);
    setEditAllLibs(u.all_libraries);
    setEditLibIds(u.library_ids ?? []);
    setEditCanRequest(u.can_request ?? true);
    setEditAutoApprove(u.auto_approve_requests ?? false);
    setEditRequireTOTP(Boolean(u.totp_required));
    setEditMaxRating(u.max_content_rating ?? '');
    setEditIsKids(Boolean(u.is_kids));
    setEditHouseholdVisible(u.household_visible !== false);
    setEditRemoteCap(u.remote_max_bitrate ?? 0);
  }

  async function handleSaveEdit(e: FormEvent, u: AdminUser) {
    e.preventDefault();
    setEditErr('');
    if (!editDisplay.trim()) {
      setEditDisplayErr('Enter a display name.');
      return;
    }
    setEditDisplayErr('');
    try {
      await api.updateUser(u.id, {
        display_name: editDisplay.trim(),
        role: u.id === currentUserId ? undefined : editRole,
        all_libraries: editRole === 'admin' ? true : editAllLibs,
        library_ids: editRole === 'admin' || editAllLibs ? undefined : editLibIds,
        can_request: editRole === 'admin' ? true : editCanRequest,
        auto_approve_requests: editRole === 'admin' ? true : editAutoApprove,
        totp_required: editRequireTOTP,
        max_content_rating: editRole === 'admin' ? '' : editMaxRating,
        is_kids: editRole === 'admin' ? false : editIsKids,
        household_visible: editHouseholdVisible,
        remote_max_bitrate: editRemoteCap,
      });
      setEditUserId('');
      onChanged();
    } catch (err) {
      setEditErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t save changes.') : 'Couldn’t save changes.',
      );
    }
  }

  async function openSessions(u: AdminUser) {
    if (sessionsUserId === u.id) {
      setSessionsUserId('');
      return;
    }
    setEditUserId('');
    setResetUserId('');
    setAdmitUserId('');
    setSessionsErr('');
    setSessionsUserId(u.id);
    setLoadingSessions(true);
    try {
      const res = await api.listUserSessions(u.id);
      setUserSessions(res.sessions);
    } catch (err) {
      setSessionsErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t load sessions.') : 'Couldn’t load sessions.',
      );
    } finally {
      setLoadingSessions(false);
    }
  }

  async function handleRevokeAllSessions(u: AdminUser) {
    setSessionsErr('');
    try {
      await api.revokeUserSessions(u.id);
      setUserSessions([]);
      onChanged();
    } catch (err) {
      setSessionsErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t sign out sessions.') : 'Couldn’t sign out sessions.',
      );
    }
  }

  async function handleToggleDisabled(u: AdminUser) {
    setRowErr(null);
    try {
      await api.updateUser(u.id, { disabled: !u.disabled });
      onChanged();
    } catch (err) {
      setRowErr({
        userId: u.id,
        message: err instanceof ApiError ? formatServerError(err.message, 'Couldn’t update account.') : 'Couldn’t update account.',
      });
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    if (resetPassword.length < 8) {
      setResetErr('Password must be at least 8 characters.');
      return;
    }
    setResetErr('');
    try {
      await api.updateUser(resetUserId, { password: resetPassword });
      setResetUserId('');
      setResetPassword('');
      onChanged();
    } catch (err) {
      setResetErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t change password.') : 'Couldn’t change password.',
      );
    }
  }

  async function handleDeleteUser(u: AdminUser) {
    setDeletingUser(true);
    setDeleteErr('');
    try {
      await api.deleteUser(u.id);
      setConfirmDeleteUser(null);
      onChanged();
    } catch (err) {
      setDeleteErr(
        err instanceof ApiError ? formatServerError(err.message, 'Couldn’t delete this account.') : 'Couldn’t delete this account.',
      );
    } finally {
      setDeletingUser(false);
    }
  }

  async function handleResetTOTP(u: AdminUser) {
    setRowErr(null);
    try {
      await api.adminResetUserTOTP(u.id);
      onChanged();
    } catch (err) {
      setRowErr({
        userId: u.id,
        message: err instanceof ApiError ? formatServerError(err.message, 'Couldn’t reset two-factor sign-in.') : 'Couldn’t reset two-factor sign-in.',
      });
    }
  }

  async function handleClearPIN(u: AdminUser) {
    setRowErr(null);
    try {
      await api.updateUser(u.id, { pin: '' });
      onChanged();
    } catch (err) {
      setRowErr({
        userId: u.id,
        message: err instanceof ApiError ? formatServerError(err.message, 'Couldn’t clear profile PIN.') : 'Couldn’t clear profile PIN.',
      });
    }
  }

  const ownerById = new Map(users.map((u) => [u.id, u]));

  return (
    <div className="space-y-6">
      {/* Existing Accounts (first) */}
      <div className={`${PANEL} px-5 sm:px-6 py-2.5`}>
        {loading && users.length === 0 ? (
          <div className="py-3">
            <CompactRowsSkeleton count={3} />
          </div>
        ) : (
          <div className="divide-y divide-tone/[0.08]">
            {users.map((u) => {
              const isSelf = u.id === currentUserId;
              const owner = u.is_managed && u.owner_id ? ownerById.get(u.owner_id) : undefined;
              const libSummary = u.all_libraries
                ? 'All libraries'
                : `${u.library_ids?.length ?? 0} of ${libraries.length} libraries`;
              return (
                <div key={u.id} className="py-4 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      <ProfileAvatar
                        displayName={u.display_name}
                        username={u.username}
                        avatarUrl={u.avatar_url}
                        avatarIcon={u.avatar_icon}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-[15px] text-ink">{u.display_name}</span>
                          {!u.is_managed && <span className="text-sm text-ink-secondary">@{u.username}</span>}
                          {u.is_managed ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-tone/[0.08] border border-tone/10 text-xs font-medium text-ink-secondary">
                              Profile{owner ? ` · @${owner.username}` : ''}
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                              {u.role === 'admin' ? 'Admin' : 'Member'}
                            </span>
                          )}
                          {u.is_kids && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                              <Shield className="w-3 h-3" aria-hidden="true" />
                              Kids
                            </span>
                          )}
                          {u.max_content_rating && (
                            <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] border border-tone/10 text-xs font-medium tabular-nums text-ink-secondary">
                              ≤ {u.max_content_rating}
                            </span>
                          )}
                          {(u.remote_max_bitrate ?? 0) > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium tabular-nums text-ink-secondary">
                              Remote ≤ {formatMbps(u.remote_max_bitrate ?? 0)}
                            </span>
                          )}
                          {u.has_pin && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                              <Lock className="w-3 h-3" aria-hidden="true" />
                              PIN
                            </span>
                          )}
                          {u.household_visible === false && (
                            <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                              Hidden
                            </span>
                          )}
                          {u.totp_enabled && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-healthy/15 text-xs font-medium text-healthy">
                              <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                              2FA
                            </span>
                          )}
                          {u.totp_required && !u.totp_enabled && (
                            <span className="px-2 py-0.5 rounded-full bg-warning/15 text-xs font-medium text-warning">
                              2FA required
                            </span>
                          )}
                          {u.disabled && (
                            <span className="px-2 py-0.5 rounded-full bg-danger/15 text-xs font-medium text-danger">
                              Disabled
                            </span>
                          )}
                          {isSelf && <span className="text-xs font-medium text-ink-secondary">(you)</span>}
                        </div>
                        <div className="text-[13px] tabular-nums text-ink-secondary mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                          <span>{libSummary}</span>
                          <span>·</span>
                          <span>
                            {u.active_sessions} active {u.active_sessions === 1 ? 'session' : 'sessions'}
                          </span>
                          {u.role !== 'admin' && u.can_request === false && (
                            <>
                              <span>·</span>
                              <span>Requests off</span>
                            </>
                          )}
                          {u.role !== 'admin' && u.can_request !== false && u.auto_approve_requests && (
                            <>
                              <span>·</span>
                              <span className="text-ink">Requests auto-approved</span>
                            </>
                          )}
                          {u.last_login_at && (
                            <>
                              <span>·</span>
                              <span>Last sign-in {new Date(u.last_login_at).toLocaleDateString()}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => openEdit(u)}
                        className={`${TONAL_PILL} ${editUserId === u.id ? 'bg-tone/16' : ''}`}
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => openSessions(u)}
                        className={`${TONAL_PILL} ${sessionsUserId === u.id ? 'bg-tone/16' : ''}`}
                      >
                        <Laptop className="w-3.5 h-3.5" aria-hidden="true" />
                        Sessions
                      </button>

                      <div className="relative" ref={menuFor === u.id ? menuRef : undefined}>
                        <button
                          ref={menuFor === u.id ? menuButtonRef : undefined}
                          type="button"
                          aria-label={`More actions for ${u.display_name}`}
                          aria-haspopup="menu"
                          aria-expanded={menuFor === u.id}
                          title="More actions"
                          onClick={() => setMenuFor((v) => (v === u.id ? '' : u.id))}
                          className={`inline-flex items-center justify-center w-11 h-11 rounded-full transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                            menuFor === u.id
                              ? 'bg-tone/12 text-ink'
                              : 'text-ink-secondary hover:text-ink hover:bg-tone/10'
                          }`}
                        >
                          <MoreHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
                        </button>
                        {menuFor === u.id && (
                          <div
                            ref={menuPanelRef}
                            role="menu"
                            className="absolute right-0 top-12 z-30 w-60 rounded-[22px] bg-surface/95 backdrop-blur-xl backdrop-saturate-150 border border-tone/12 shadow-2xl p-1.5"
                          >
                            {!u.is_managed && (
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuFor('');
                                  setEditUserId('');
                                  setSessionsUserId('');
                                  setAdmitUserId('');
                                  setResetErr('');
                                  setResetPassword('');
                                  setResetUserId(resetUserId === u.id ? '' : u.id);
                                }}
                                className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                              >
                                <KeyRound className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
                                Reset password
                              </button>
                            )}
                            {airlockActive && !u.is_managed && (
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuFor('');
                                  setEditUserId('');
                                  setSessionsUserId('');
                                  setResetUserId('');
                                  setAdmitPair(null);
                                  setAdmitKnock('');
                                  setAdmitErr('');
                                  setAdmitUserId(admitUserId === u.id ? '' : u.id);
                                }}
                                className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                              >
                                <Tv className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
                                Admit device
                              </button>
                            )}
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setMenuFor('');
                                setImportTarget(u);
                              }}
                              className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              <ArrowLeftRight className="w-4 h-4 text-ink-secondary shrink-0" aria-hidden="true" />
                              Import watch history…
                            </button>
                            {u.has_pin && (
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuFor('');
                                  void handleClearPIN(u);
                                }}
                                className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                              >
                                <LockOpen className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />
                                Clear profile PIN
                              </button>
                            )}
                            {u.totp_enabled && (
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMenuFor('');
                                  void handleResetTOTP(u);
                                }}
                                className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                              >
                                <ShieldOff className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />
                                Reset two-factor sign-in
                              </button>
                            )}
                            {!isSelf && (
                              <>
                                <div className="my-1 border-t border-tone/[0.08]" role="separator" />
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setMenuFor('');
                                    void handleToggleDisabled(u);
                                  }}
                                  className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-ink hover:bg-tone/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  {u.disabled ? (
                                    <>
                                      <CheckCircle className="w-4 h-4 text-healthy shrink-0" aria-hidden="true" />
                                      Enable account
                                    </>
                                  ) : (
                                    <>
                                      <Ban className="w-4 h-4 text-warning shrink-0" aria-hidden="true" />
                                      Disable account
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setMenuFor('');
                                    setDeleteErr('');
                                    setConfirmDeleteUser(u);
                                  }}
                                  className="w-full flex items-center gap-2.5 h-10 px-3 rounded-[14px] text-sm font-medium text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                                  Delete account…
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {rowErr?.userId === u.id && (
                    <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3.5 py-2 text-sm text-danger">
                      {rowErr.message}
                    </div>
                  )}

                  {/* Inline Edit Panel */}
                  {editUserId === u.id && (
                    <form
                      onSubmit={(e) => handleSaveEdit(e, u)}
                      noValidate
                      className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-3"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label htmlFor={`edit-display-${u.id}`} className="block text-[13px] text-ink-secondary mb-1">
                            Display name
                          </label>
                          <input
                            id={`edit-display-${u.id}`}
                            type="text"
                            aria-invalid={Boolean(editDisplayErr)}
                            value={editDisplay}
                            onChange={(e) => {
                              setEditDisplay(e.target.value);
                              if (editDisplayErr) setEditDisplayErr('');
                            }}
                            className="w-full rounded-xl bg-surface border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          />
                          {editDisplayErr && <p className="text-xs text-danger mt-1">{editDisplayErr}</p>}
                        </div>
                        <div>
                          <label htmlFor={`edit-role-${u.id}`} className="block text-[13px] text-ink-secondary mb-1">
                            Role
                          </label>
                          <select
                            id={`edit-role-${u.id}`}
                            disabled={isSelf || Boolean(u.is_managed)}
                            value={editRole}
                            onChange={(e) => setEditRole(e.target.value as 'member' | 'admin')}
                            className="w-full rounded-xl bg-surface border border-tone/12 disabled:opacity-60 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            <option value="member">Member</option>
                            <option value="admin">Admin</option>
                          </select>
                        </div>
                        <div className="flex items-end gap-2">
                          <button
                            type="submit"
                            className="rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm px-4 cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            Save changes
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditUserId('')}
                            className="rounded-full bg-tone/[0.08] text-sm text-ink-secondary hover:text-ink px-4 cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-tone/[0.08] flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                        <label className="inline-flex items-center gap-2 text-ink cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editHouseholdVisible}
                            onChange={(e) => setEditHouseholdVisible(e.target.checked)}
                            className="accent-accent"
                          />
                          Show in household switcher
                        </label>
                        {!u.is_managed && (
                          <label className="inline-flex items-center gap-2 text-ink cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editRequireTOTP}
                              onChange={(e) => setEditRequireTOTP(e.target.checked)}
                              className="accent-accent"
                            />
                            Require two-factor sign-in
                          </label>
                        )}
                      </div>

                      {editRole === 'member' && (
                        <div className="pt-2 border-t border-tone/[0.08] flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                          <label className="inline-flex items-center gap-2 text-ink cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editIsKids}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setEditIsKids(next);
                                if (next && !editMaxRating) setEditMaxRating('PG');
                              }}
                              className="accent-accent"
                            />
                            Kids profile
                          </label>
                          <label className="inline-flex items-center gap-2 text-ink">
                            <span className="text-ink-secondary text-[13px]">Highest age rating</span>
                            <select
                              value={editMaxRating}
                              onChange={(e) => setEditMaxRating(e.target.value)}
                              aria-label="Highest age rating"
                              className="rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer"
                            >
                              {CONTENT_RATINGS.map((r) => (
                                <option key={r.value || 'unrestricted'} value={r.value}>
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}

                      <div className="pt-2 border-t border-tone/[0.08] space-y-1 text-sm">
                        <label className="inline-flex items-center gap-2 text-ink">
                          <span className="text-ink-secondary text-[13px]">Remote quality limit</span>
                          <select
                            value={editRemoteCap}
                            onChange={(e) => setEditRemoteCap(Number(e.target.value))}
                            aria-label="Remote quality limit"
                            className="rounded-xl bg-surface border border-tone/12 h-10 px-3 text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer"
                          >
                            {REMOTE_CAPS.some((c) => c.value === editRemoteCap) ? null : (
                              <option value={editRemoteCap}>{formatMbps(editRemoteCap)}</option>
                            )}
                            {REMOTE_CAPS.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <p className="text-[13px] leading-relaxed text-ink-secondary">
                          Caps quality when watching away from home. Home playback is never limited. Only applies when
                          transcoding is on.{u.is_managed ? '' : ' Profiles without their own limit use this one.'}
                        </p>
                      </div>

                      {editRole === 'member' && (
                        <div className="pt-2 border-t border-tone/[0.08] flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                          <label className="inline-flex items-center gap-2 text-ink cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editCanRequest}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setEditCanRequest(next);
                                if (!next) setEditAutoApprove(false);
                              }}
                              className="accent-accent"
                            />
                            Can request titles
                          </label>
                          <label
                            className={`inline-flex items-center gap-2 text-ink ${
                              editCanRequest ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!editCanRequest}
                              checked={editAutoApprove}
                              onChange={(e) => setEditAutoApprove(e.target.checked)}
                              className="accent-accent"
                            />
                            Auto-approve requests
                          </label>
                        </div>
                      )}

                      {editRole === 'member' && libraries.length > 0 && (
                        <div className="pt-2 border-t border-tone/[0.08] flex flex-wrap items-center gap-3 text-sm">
                          <label className="inline-flex items-center gap-2 text-ink cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editAllLibs}
                              onChange={(e) => setEditAllLibs(e.target.checked)}
                              className="accent-accent"
                            />
                            Access to all libraries
                          </label>
                          {!editAllLibs && (
                            <div className="flex flex-wrap items-center gap-2 pl-2 border-l border-tone/[0.08]">
                              {libraries.map((lib) => (
                                <label
                                  key={lib.id}
                                  className="inline-flex items-center gap-2 px-3.5 h-10 rounded-full bg-tone/[0.06] hover:bg-tone/[0.1] text-ink cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={editLibIds.includes(lib.id)}
                                    onChange={() => setEditLibIds((prev) => toggleLib(prev, lib.id))}
                                    className="accent-accent"
                                  />
                                  {lib.name}
                                </label>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {editErr && (
                        <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                          {editErr}
                        </div>
                      )}
                    </form>
                  )}

                  {/* Inline Sessions Panel */}
                  {sessionsUserId === u.id && (
                    <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium text-ink">
                          Active sessions for @{u.username}
                        </span>
                        {userSessions.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleRevokeAllSessions(u)}
                            className="text-sm font-medium text-danger hover:underline cursor-pointer"
                          >
                            Sign out all devices
                          </button>
                        )}
                      </div>
                      {sessionsErr && (
                        <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                          {sessionsErr}
                        </div>
                      )}
                      {loadingSessions ? (
                        <p className="text-sm text-ink-secondary">Loading sessions…</p>
                      ) : userSessions.length === 0 ? (
                        <p className="text-sm text-ink-secondary">No active sessions.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {userSessions.map((s) => (
                            <div
                              key={s.id}
                              className="flex flex-wrap items-center justify-between gap-2 text-sm tabular-nums text-ink-secondary bg-surface/80 rounded-xl px-3 py-2"
                            >
                              <div>
                                <span className="text-ink">{s.client_name || s.client_kind}</span>
                                {s.current && <span className="ml-2 text-healthy">(this device)</span>}
                              </div>
                              <div className="flex items-center gap-3 text-[13px] text-ink-secondary">
                                <span>{s.ip_address || 'Local'}</span>
                                <span>Last seen {new Date(s.last_seen_at).toLocaleString()}</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Airlock Device Admission */}
                  {admitUserId === u.id && (
                    <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-3">
                      <div className="space-y-1">
                        <div className="text-sm font-medium text-ink">
                          Admit a device for @{u.username}
                        </div>
                        {u.id !== currentUserId && (
                          <p className="text-xs text-ink-secondary leading-relaxed">
                            <span className="font-medium text-warning">Note:</span> Pair TV / app creates a one-time
                            code that lets the device in and signs it in as @{u.username} without a password or 2FA
                            (logged and @{u.username} is notified). Browser links only let the browser through Airlock.
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={admitTTL}
                          onChange={(e) => setAdmitTTL(Number(e.target.value))}
                          className="rounded-xl bg-surface border border-tone/12 h-11 px-3 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <option value={5}>5 min code</option>
                          <option value={10}>10 min code</option>
                          <option value={15}>15 min code</option>
                        </select>
                        <button
                          type="button"
                          disabled={admitBusy}
                          onClick={() => void handleAdminPairUser(u)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent text-sm font-semibold h-11 px-4 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <Tv className="w-3.5 h-3.5" aria-hidden="true" />
                          Pair TV / app
                        </button>
                        <button
                          type="button"
                          disabled={admitBusy}
                          onClick={() => void handleAdminKnockUser(u)}
                          className={TONAL_PILL}
                        >
                          <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Browser link
                        </button>
                      </div>
                      {admitErr && (
                        <div className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                          {admitErr}
                        </div>
                      )}
                      {admitPair && (() => {
                        const pairURL = `${(publicUrl?.trim() || window.location.origin).replace(/\/+$/, '')}${admitPair.pair_path}`;
                        return (
                          <div className="rounded-2xl bg-healthy/10 border border-healthy/30 p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="text-xs text-healthy font-medium">
                                  TV/app: enter code (signs in as @{u.username}) · Browser: open link below
                                </div>
                                <div className="font-mono text-xl font-bold tracking-[0.2em] text-ink mt-0.5">
                                  {admitPair.code}
                                </div>
                              </div>
                              <div className="text-xs text-ink-secondary">
                                Expires {new Date(admitPair.expires_at).toLocaleTimeString()}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 rounded-xl bg-canvas/80 border border-tone/12 px-2.5 py-1.5">
                              <span className="flex-1 font-mono text-xs text-ink truncate">{pairURL}</span>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (await copyText(pairURL)) {
                                    setAdmitCopied(true);
                                    setTimeout(() => setAdmitCopied(false), 2000);
                                  }
                                }}
                                className="inline-flex items-center gap-1 rounded-full bg-elevated hover:bg-hairline px-3 h-8 text-xs font-medium text-ink cursor-pointer shrink-0"
                              >
                                {admitCopied ? (
                                  <Check className="w-3 h-3 text-healthy" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                                {admitCopied ? 'Copied' : 'Copy link'}
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                      {admitKnock && (
                        <div className="flex items-center gap-2 rounded-2xl bg-healthy/10 border border-healthy/30 p-2.5">
                          <input
                            type="text"
                            readOnly
                            value={admitKnock}
                            onFocus={(e) => e.currentTarget.select()}
                            className="flex-1 bg-transparent font-mono text-xs text-ink focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              if (await copyText(admitKnock)) {
                                setAdmitCopied(true);
                                setTimeout(() => setAdmitCopied(false), 2000);
                              }
                            }}
                            className={TONAL_PILL}
                          >
                            {admitCopied ? <Check className="w-3.5 h-3.5 text-healthy" /> : <Copy className="w-3.5 h-3.5" />}
                            {admitCopied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inline Password Reset */}
                  {resetUserId === u.id && (
                    <form
                      onSubmit={handleResetPassword}
                      noValidate
                      className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-2.5"
                    >
                      <label htmlFor={`reset-pw-${u.id}`} className="block text-[13px] font-medium text-ink">
                        New password for @{u.username}
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          id={`reset-pw-${u.id}`}
                          type="password"
                          aria-invalid={Boolean(resetErr)}
                          value={resetPassword}
                          onChange={(e) => {
                            setResetPassword(e.target.value);
                            if (resetErr) setResetErr('');
                          }}
                          placeholder="At least 8 characters"
                          className="flex-1 min-w-[200px] max-w-xs rounded-xl bg-surface border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        />
                        <button
                          type="submit"
                          className="rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Save password
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetUserId('');
                            setResetPassword('');
                            setResetErr('');
                          }}
                          className="rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/10 h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                      </div>
                      {resetErr && <p className="text-xs text-danger">{resetErr}</p>}
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ImportServersCard />

      {/* Add User Form Dialog */}
      <FormDialog
        open={addOpen}
        title="Add user"
        description="Creates an account with its own login and library access. Each person can add family or kids profiles from their profile switcher."
        dirty={addDirty}
        busy={creating}
        initialFocusRef={usernameInputRef}
        returnFocusRef={addTriggerRef}
        onClose={() => onCloseAdd?.()}
        onDiscard={() => {
          resetAddForm();
          onCloseAdd?.();
        }}
      >
        {({ requestClose }) => (
        <form onSubmit={handleCreateUser} noValidate className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="add-user-username" className="block text-[13px] font-medium text-ink">
                Username
              </label>
              <input
                ref={usernameInputRef}
                id="add-user-username"
                type="text"
                autoComplete="off"
                aria-invalid={Boolean(usernameErr)}
                aria-describedby={usernameErr ? 'add-user-username-err' : undefined}
                placeholder="e.g. alex"
                value={newUsername}
                onChange={(e) => {
                  setNewUsername(e.target.value);
                  if (usernameErr) setUsernameErr('');
                }}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
              {usernameErr && (
                <p id="add-user-username-err" className="text-xs text-danger">
                  {usernameErr}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="add-user-display" className="block text-[13px] font-medium text-ink">
                Display name (optional)
              </label>
              <input
                id="add-user-display"
                type="text"
                placeholder="e.g. Alex"
                value={newDisplay}
                onChange={(e) => setNewDisplay(e.target.value)}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="add-user-password" className="block text-[13px] font-medium text-ink">
                Password
              </label>
              <input
                id="add-user-password"
                type="password"
                autoComplete="new-password"
                aria-invalid={Boolean(passwordErr)}
                aria-describedby={passwordErr ? 'add-user-password-err' : undefined}
                placeholder="At least 8 characters"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (passwordErr) setPasswordErr('');
                }}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              />
              {passwordErr && (
                <p id="add-user-password-err" className="text-xs text-danger">
                  {passwordErr}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="add-user-role" className="block text-[13px] font-medium text-ink">
                Role
              </label>
              <select
                id="add-user-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as 'member' | 'admin')}
                className="w-full rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </div>
          </div>

          <div className="divide-y divide-tone/[0.06] border-t border-tone/[0.06]">
            <SwitchRow
              label="Show in household switcher"
              description="Their profile appears on the who’s-watching screen."
              checked={newHouseholdVisible}
              onChange={setNewHouseholdVisible}
            />
            <SwitchRow
              label="Require two-factor sign-in"
              description="They set up an authenticator app the first time they sign in."
              checked={newRequireTOTP}
              onChange={setNewRequireTOTP}
            />
            {newRole === 'member' && (
              <>
                <SwitchRow
                  label="Kids profile"
                  description="Limited to the age rating below."
                  checked={newIsKids}
                  onChange={(next) => {
                    setNewIsKids(next);
                    if (next && !newMaxRating) setNewMaxRating('PG');
                  }}
                />
                <div className="py-3 flex items-center justify-between gap-4">
                  <label htmlFor="new-user-max-rating" className="text-sm font-medium text-ink">
                    Highest age rating
                  </label>
                  <select
                    id="new-user-max-rating"
                    value={newMaxRating}
                    onChange={(e) => setNewMaxRating(e.target.value)}
                    className="w-44 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-sm text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    {CONTENT_RATINGS.map((r) => (
                      <option key={r.value || 'unrestricted'} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
            {newRole === 'member' && libraries.length > 0 && (
              <SwitchRow label="Access to all libraries" checked={newAllLibs} onChange={setNewAllLibs}>
                {!newAllLibs && (
                  <div className="flex flex-wrap items-center gap-2 mt-3">
                    {libraries.map((lib) => (
                      <label
                        key={lib.id}
                        className="inline-flex items-center gap-2 px-3.5 h-10 rounded-full bg-tone/[0.06] hover:bg-tone/[0.1] text-sm text-ink cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={newLibIds.includes(lib.id)}
                          onChange={() => setNewLibIds((prev) => toggleLib(prev, lib.id))}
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
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              {creating ? 'Adding…' : 'Add user'}
            </button>
          </div>
        </form>
        )}
      </FormDialog>

      {/* Confirm Delete Account Dialog */}
      <ConfirmDialog
        open={confirmDeleteUser !== null}
        title={confirmDeleteUser ? `Delete ${confirmDeleteUser.display_name}?` : 'Delete account?'}
        description={
          confirmDeleteUser ? (
            <p>
              This permanently deletes <span className="font-medium text-ink">{confirmDeleteUser.display_name}</span>{' '}
              (@{confirmDeleteUser.username}), along with their watch history, watchlist, and active sessions.
            </p>
          ) : null
        }
        tone="danger"
        confirmLabel="Delete account"
        busyLabel="Deleting…"
        busy={deletingUser}
        error={deleteErr}
        onConfirm={() => {
          if (confirmDeleteUser) void handleDeleteUser(confirmDeleteUser);
        }}
        onClose={() => {
          setConfirmDeleteUser(null);
          setDeleteErr('');
        }}
      />

      {importTarget && (
        <WatchStateImportModal
          targetUser={{
            id: importTarget.id,
            display_name: importTarget.display_name,
            username: importTarget.username,
          }}
          onClose={() => setImportTarget(null)}
          onImported={onChanged}
        />
      )}
    </div>
  );
}
