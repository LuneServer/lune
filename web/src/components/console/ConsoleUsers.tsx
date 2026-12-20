import { useEffect, useState, type FormEvent } from 'react';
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
import { ProfileAvatar } from '../ProfileAvatar';
import { WatchStateImportModal } from '../WatchStateImportModal';
import { ImportServersCard } from './ImportServersCard';
import { SwitchRow } from './ui';
import { CompactRowsSkeleton } from '../LoadingSkeleton';

const CONTENT_RATINGS: { value: string; label: string }[] = [
  { value: '', label: 'Unrestricted' },
  { value: 'G', label: 'G (all ages)' },
  { value: 'PG', label: 'PG' },
  { value: 'PG-13', label: 'PG-13' },
  { value: 'R', label: 'R' },
  { value: 'NC-17', label: 'NC-17' },
];

interface Props {
  currentUserId: string;
  users: AdminUser[];
  loading?: boolean;
  libraries: Library[];
  publicUrl?: string;
  onChanged: () => void;
}

// Remote quality caps offered in the user editor: the same ladder as the player's quality menu.
const REMOTE_CAPS: { value: number; label: string }[] = [
  { value: 0, label: 'No limit' },
  ...QUALITY_LADDER.map((r) => ({ value: r.maxBitrate ?? 0, label: r.label })),
];

export function ConsoleUsers({ currentUserId, users, loading = false, libraries, publicUrl, onChanged }: Props) {
  // Create user form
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
  const [userErr, setUserErr] = useState('');

  // Inline panels per user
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

  const [importTarget, setImportTarget] = useState<AdminUser | null>(null);

  const [resetUserId, setResetUserId] = useState('');
  const [resetPassword, setResetPassword] = useState('');

  const [sessionsUserId, setSessionsUserId] = useState('');
  const [userSessions, setUserSessions] = useState<SessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  // Airlock per-user device admission panel
  const [airlockActive, setAirlockActive] = useState(false);
  const [admitUserId, setAdmitUserId] = useState('');
  const [admitBusy, setAdmitBusy] = useState(false);
  const [admitTTL, setAdmitTTL] = useState(5);
  const [admitPair, setAdmitPair] = useState<AirlockPairWindow | null>(null);
  const [admitKnock, setAdmitKnock] = useState('');
  const [admitCopied, setAdmitCopied] = useState(false);

  useEffect(() => {
    api
      .getAirlockStatus()
      .then((st) => setAirlockActive(Boolean(st.active)))
      .catch(() => setAirlockActive(false));
  }, []);

  async function handleAdminPairUser(u: AdminUser) {
    setUserErr('');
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
      setUserErr(err instanceof ApiError ? err.message : 'Failed to open pairing code');
    } finally {
      setAdmitBusy(false);
    }
  }

  async function handleAdminKnockUser(u: AdminUser) {
    setUserErr('');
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
      setUserErr(err instanceof ApiError ? err.message : 'Failed to create knock link');
    } finally {
      setAdmitBusy(false);
    }
  }

  function toggleLib(list: string[], id: string): string[] {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setUserErr('');
    try {
      await api.createUser({
        username: newUsername,
        display_name: newDisplay || undefined,
        password: newPassword,
        role: newRole,
        all_libraries: newRole === 'admin' ? true : newAllLibs,
        library_ids: newRole === 'admin' || newAllLibs ? undefined : newLibIds,
        totp_required: newRequireTOTP,
        max_content_rating: newRole === 'admin' ? '' : newMaxRating,
        is_kids: newRole === 'admin' ? false : newIsKids,
        household_visible: newHouseholdVisible,
      });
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
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to create user');
    }
  }

  function openEdit(u: AdminUser) {
    if (editUserId === u.id) {
      setEditUserId('');
      return;
    }
    setResetUserId('');
    setSessionsUserId('');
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
    setUserErr('');
    try {
      await api.updateUser(u.id, {
        display_name: editDisplay,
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
      setUserErr(err instanceof ApiError ? err.message : 'Failed to update user');
    }
  }

  async function openSessions(u: AdminUser) {
    if (sessionsUserId === u.id) {
      setSessionsUserId('');
      return;
    }
    setEditUserId('');
    setResetUserId('');
    setSessionsUserId(u.id);
    setLoadingSessions(true);
    try {
      const res = await api.listUserSessions(u.id);
      setUserSessions(res.sessions);
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to load sessions');
    } finally {
      setLoadingSessions(false);
    }
  }

  async function handleRevokeAllSessions(u: AdminUser) {
    setUserErr('');
    try {
      await api.revokeUserSessions(u.id);
      setUserSessions([]);
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to revoke sessions');
    }
  }

  async function handleToggleDisabled(u: AdminUser) {
    setUserErr('');
    try {
      await api.updateUser(u.id, { disabled: !u.disabled });
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to update user');
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setUserErr('');
    try {
      await api.updateUser(resetUserId, { password: resetPassword });
      setResetUserId('');
      setResetPassword('');
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to reset password');
    }
  }

  async function handleDeleteUser(u: AdminUser) {
    setUserErr('');
    try {
      await api.deleteUser(u.id);
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to delete user');
    }
  }

  async function handleResetTOTP(u: AdminUser) {
    setUserErr('');
    try {
      await api.adminResetUserTOTP(u.id);
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to reset 2FA');
    }
  }

  async function handleClearPIN(u: AdminUser) {
    setUserErr('');
    try {
      await api.updateUser(u.id, { pin: '' });
      onChanged();
    } catch (err) {
      setUserErr(err instanceof ApiError ? err.message : 'Failed to clear PIN');
    }
  }

  const ownerById = new Map(users.map((u) => [u.id, u]));

  return (
    <div className="space-y-6">
      {/* Create User */}
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6 space-y-4">
        <div>
          <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">Create household account</h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            Users are standalone household accounts with their own login and library permissions. Each user can add and manage their own Kids and family profiles from the profile switcher.
          </p>
        </div>

        <form onSubmit={handleCreateUser} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <input
              type="text"
              required
              placeholder="Username"
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="md:col-span-3 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <input
              type="text"
              placeholder="Display name"
              value={newDisplay}
              onChange={(e) => setNewDisplay(e.target.value)}
              className="md:col-span-2 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <input
              type="password"
              required
              minLength={8}
              placeholder="Password (min 8)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="md:col-span-3 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            />
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as 'member' | 'admin')}
              className="md:col-span-2 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
            <button
              type="submit"
              className="md:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <UserPlus className="w-4 h-4" />
              Add user
            </button>
          </div>

          <div className="divide-y divide-tone/[0.06] border-t border-tone/[0.06]">
            <SwitchRow
              label="Show in household switcher"
              description="Their profile appears on the who's-watching screen."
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
                <div className="py-3 flex items-center justify-between gap-6">
                  <label htmlFor="new-user-max-rating" className="text-sm font-medium text-ink">
                    Highest age rating
                  </label>
                  <select
                    id="new-user-max-rating"
                    value={newMaxRating}
                    onChange={(e) => setNewMaxRating(e.target.value)}
                    className="w-48 rounded-xl bg-canvas border border-tone/12 h-11 px-3.5 text-sm text-ink cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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
        </form>

        {userErr && (
          <div className="rounded-2xl bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
            {userErr}
          </div>
        )}
      </div>

      {/* Existing Accounts */}
      <div className="rounded-[24px] bg-surface border border-tone/[0.08] p-5 sm:p-6">
        <h3 className="text-base font-semibold text-ink mb-3">
          {loading && users.length === 0 ? 'Accounts' : `Accounts (${users.length})`}
        </h3>

        {loading && users.length === 0 ? (
          <CompactRowsSkeleton count={3} />
        ) : (
        <div className="divide-y divide-tone/[0.08]">
          {users.map((u) => {
            const isSelf = u.id === currentUserId;
            const owner = u.is_managed && u.owner_id ? ownerById.get(u.owner_id) : undefined;
            const libSummary = u.all_libraries
              ? 'All libraries'
              : `${u.library_ids?.length ?? 0} of ${libraries.length} libraries`;
            return (
              <div key={u.id} className="py-3.5 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <ProfileAvatar
                      displayName={u.display_name}
                      username={u.username}
                      avatarUrl={u.avatar_url}
                      avatarIcon={u.avatar_icon}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-medium text-sm text-ink">{u.display_name}</span>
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
                            <Shield className="w-3 h-3" />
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
                            <Lock className="w-3 h-3" />
                            PIN
                          </span>
                        )}
                        {u.household_visible === false && (
                          <span className="px-2 py-0.5 rounded-md bg-tone/[0.08] text-xs font-medium text-ink-secondary">
                            hidden
                          </span>
                        )}
                        {u.totp_enabled && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-healthy/15 text-xs font-medium text-healthy">
                            <ShieldCheck className="w-3 h-3" />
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
                            disabled
                          </span>
                        )}
                        {isSelf && (
                          <span className="text-xs font-medium text-ink-secondary">(you)</span>
                        )}
                      </div>
                      <div className="text-[13px] tabular-nums text-ink-secondary mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                        <span>{libSummary}</span>
                        <span>
                          {u.active_sessions} active {u.active_sessions === 1 ? 'session' : 'sessions'}
                        </span>
                        {u.role !== 'admin' && u.can_request === false && (
                          <span className="text-ink-secondary">requests off</span>
                        )}
                        {u.role !== 'admin' && u.can_request !== false && u.auto_approve_requests && (
                          <span className="text-ink">auto-approve requests</span>
                        )}
                        {u.last_login_at && (
                          <span className="text-ink-secondary">
                            last login {new Date(u.last_login_at).toLocaleDateString()}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => openEdit(u)}
                      className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => openSessions(u)}
                      className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Laptop className="w-3.5 h-3.5" />
                      Sessions
                    </button>
                    {airlockActive && !u.is_managed && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditUserId('');
                          setSessionsUserId('');
                          setResetUserId('');
                          setAdmitPair(null);
                          setAdmitKnock('');
                          setAdmitUserId(admitUserId === u.id ? '' : u.id);
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <Tv className="w-3.5 h-3.5" />
                        Admit device
                      </button>
                    )}
                    {!u.is_managed && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditUserId('');
                          setSessionsUserId('');
                          setResetUserId(resetUserId === u.id ? '' : u.id);
                          setResetPassword('');
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        Reset password
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setImportTarget(u)}
                      title="Import watch state for this user"
                      className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                      Import
                    </button>
                    {u.has_pin && (
                      <button
                        type="button"
                        onClick={() => handleClearPIN(u)}
                        title="Clear profile PIN for this account"
                        className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <LockOpen className="w-3.5 h-3.5 text-warning" />
                        Clear PIN
                      </button>
                    )}
                    {u.totp_enabled && (
                      <button
                        type="button"
                        onClick={() => handleResetTOTP(u)}
                        title="Disable 2FA for this account (recovery)"
                        className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <ShieldOff className="w-3.5 h-3.5 text-warning" />
                        Reset 2FA
                      </button>
                    )}
                    {!isSelf && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleToggleDisabled(u)}
                          className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm text-ink h-11 px-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {u.disabled ? (
                            <>
                              <CheckCircle className="w-3.5 h-3.5 text-healthy" /> Enable
                            </>
                          ) : (
                            <>
                              <Ban className="w-3.5 h-3.5 text-warning" /> Disable
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(u)}
                          className="inline-flex items-center justify-center w-11 h-11 rounded-full text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Inline Edit Panel */}
                {editUserId === u.id && (
                  <form
                    onSubmit={(e) => handleSaveEdit(e, u)}
                    className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[13px] text-ink-secondary mb-1">Display name</label>
                        <input
                          type="text"
                          required
                          value={editDisplay}
                          onChange={(e) => setEditDisplay(e.target.value)}
                          className="w-full rounded-xl bg-canvas border border-tone/12 px-3.5 py-1.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        />
                      </div>
                      <div>
                        <label className="block text-[13px] text-ink-secondary mb-1">Role</label>
                        <select
                          disabled={isSelf || Boolean(u.is_managed)}
                          value={editRole}
                          onChange={(e) => setEditRole(e.target.value as 'member' | 'admin')}
                          className="w-full rounded-xl bg-canvas border border-tone/12 disabled:opacity-60 px-3.5 py-1.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <option value="member">Member</option>
                          <option value="admin">Admin</option>
                        </select>
                      </div>
                      <div className="flex items-end gap-2">
                        <button
                          type="submit"
                          className="rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm px-3.5 cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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
                          Require two-factor authentication (2FA)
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
                          <span className="text-ink-secondary text-[13px]">Max content rating</span>
                          <select
                            value={editMaxRating}
                            onChange={(e) => setEditMaxRating(e.target.value)}
                            aria-label="Max content rating"
                            className="rounded-2xl bg-canvas border border-hairline px-2.5 py-1 text-sm text-ink focus:outline-none focus:border-tone/50 cursor-pointer"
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
                          className="rounded-2xl bg-canvas border border-hairline px-2.5 py-1 text-sm text-ink focus:outline-none focus:border-tone/50 cursor-pointer"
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
                      <p className="text-[13px] leading-relaxed text-ink-muted">
                        Caps playback from outside your home network; home playback is never limited. Only
                        applies when transcoding is on.{u.is_managed ? '' : ' Profiles without their own limit use this one.'}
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
                          Can request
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
                  </form>
                )}

                {/* Inline Sessions Panel */}
                {sessionsUserId === u.id && (
                  <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-ink">
                        Active Sessions for @{u.username}
                      </span>
                      {userSessions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleRevokeAllSessions(u)}
                          className="text-sm font-medium text-danger hover:underline cursor-pointer"
                        >
                          Revoke all sessions
                        </button>
                      )}
                    </div>
                    {loadingSessions ? (
                      <p className="text-sm text-ink-secondary">Loading sessions…</p>
                    ) : userSessions.length === 0 ? (
                      <p className="text-sm text-ink-secondary">No active sessions.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {userSessions.map((s) => (
                          <div
                            key={s.id}
                            className="flex flex-wrap items-center justify-between gap-2 text-sm tabular-nums text-ink-secondary bg-surface/80 rounded-md px-3 py-1.5"
                          >
                            <div>
                              <span className="text-ink">{s.client_name || s.client_kind}</span>
                              {s.current && <span className="ml-2 text-healthy">(current)</span>}
                            </div>
                            <div className="flex items-center gap-3 text-[13px] text-ink-secondary">
                              <span>{s.ip_address || 'local'}</span>
                              <span>seen {new Date(s.last_seen_at).toLocaleString()}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Airlock Device Admission */}
                {admitUserId === u.id && (
                  <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-3.5 space-y-3">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-ink">
                        Admit a Device Through Airlock for @{u.username}
                      </div>
                      {u.id !== currentUserId && (
                        <p className="text-xs text-ink-secondary">
                          <span className="font-medium text-warning">Note:</span> Pair TV / App
                          creates a one-time code that admits the device and signs it in as @
                          {u.username} without a password or 2FA (audited, and @{u.username} is
                          notified). In a web browser, it admits the browser through Airlock only.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={admitTTL}
                        onChange={(e) => setAdmitTTL(Number(e.target.value))}
                        className="rounded-xl bg-canvas border border-tone/12 h-11 px-3 text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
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
                        <Tv className="w-3.5 h-3.5" />
                        Pair TV / app
                      </button>
                      <button
                        type="button"
                        disabled={admitBusy}
                        onClick={() => void handleAdminKnockUser(u)}
                        className="inline-flex items-center gap-1.5 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] border-tone/[0.08] text-sm font-medium text-ink h-11 px-4 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        Browser knock link
                      </button>
                    </div>
                    {admitPair && (() => {
                      const pairURL = `${(publicUrl?.trim() || window.location.origin).replace(/\/+$/, '')}${admitPair.pair_path}`;
                      return (
                        <div className="rounded-2xl bg-healthy/10 border border-healthy/30 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="text-xs text-healthy font-medium">
                                TV/app: enter code (admits &amp; signs in as @{u.username}) ·
                                Browser: tap one-click link below (Airlock only)
                              </div>
                              <div className="font-mono text-xl font-bold tracking-[0.2em] text-ink mt-0.5">
                                {admitPair.code}
                              </div>
                            </div>
                            <div className="text-xs text-ink-secondary">
                              Expires {new Date(admitPair.expires_at).toLocaleTimeString()}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 rounded-md bg-canvas/80 border border-hairline px-2.5 py-1.5">
                            <span className="flex-1 font-mono text-xs text-ink truncate">
                              {pairURL}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                if (await copyText(pairURL)) {
                                  setAdmitCopied(true);
                                  setTimeout(() => setAdmitCopied(false), 2000);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded bg-elevated hover:bg-hairline px-2 py-0.5 text-xs font-medium text-ink cursor-pointer shrink-0"
                            >
                              {admitCopied ? (
                                <Check className="w-3 h-3 text-healthy" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              {admitCopied ? 'Copied' : 'Copy URL'}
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
                          className="inline-flex items-center gap-1 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] px-4 text-sm font-medium text-ink cursor-pointer h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {admitCopied ? (
                            <Check className="w-3.5 h-3.5 text-healthy" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {admitCopied ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Password Reset */}
                {resetUserId === u.id && (
                  <form onSubmit={handleResetPassword} className="flex items-center gap-2 pt-1">
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      placeholder="New password (min 8 chars)"
                      className="flex-1 max-w-xs rounded-xl bg-canvas border border-tone/12 px-3.5 py-1.5 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                    <button
                      type="submit"
                      className="rounded-full bg-accent hover:bg-accent-hover text-on-accent font-semibold text-sm h-11 px-5 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      Save password
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
        )}
      </div>

      <ImportServersCard />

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
