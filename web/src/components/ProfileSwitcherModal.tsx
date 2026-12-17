import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Loader2,
  Lock,
  Pencil,
  Plus,
  Shield,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { api, ApiError, withCacheBust, type ProfileSummary, type User } from '../lib/api';
import { clearAllCaches } from '../lib/cache';
import { DEFAULT_PROFILE_ICON, resolveProfileIcon } from '../lib/profileIcons';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { ProfileAvatar, ProfileIconPicker } from './ProfileAvatar';
import { Switch } from './Switch';

const CONTENT_RATINGS: { value: string; label: string }[] = [
  { value: '', label: 'Unrestricted' },
  { value: 'G', label: 'G (All Ages)' },
  { value: 'PG', label: 'PG' },
  { value: 'PG-13', label: 'PG-13' },
  { value: 'R', label: 'R' },
  { value: 'NC-17', label: 'NC-17' },
];

type ModalView =
  | { kind: 'grid' }
  | { kind: 'pin'; profile: ProfileSummary; mode: SwitchAuthMode }
  | { kind: 'create' }
  | { kind: 'edit'; profile: ProfileSummary };

/** What the prompt asks for: the profile's own PIN, the household owner's PIN, or the owner's password. */
type SwitchAuthMode = 'pin' | 'owner_pin' | 'owner_password';

function switchAuthModeFor(profile: ProfileSummary): SwitchAuthMode | null {
  if (profile.switch_requires) return profile.switch_requires;
  return profile.has_pin ? 'pin' : null;
}

function switchAuthModeFromError(err: unknown): SwitchAuthMode | null {
  if (!(err instanceof ApiError)) return null;
  switch (err.profileAuthError) {
    case 'pin_required':
      return 'pin';
    case 'owner_pin_required':
      return 'owner_pin';
    case 'owner_password_required':
      return 'owner_password';
    default:
      return null;
  }
}

interface Props {
  currentUser: User;
  onClose: () => void;
  onSwitched: (user: User) => void;
  onUserUpdated?: (user: User) => void;
}

export function ProfileSwitcherModal({ currentUser, onClose, onSwitched, onUserUpdated }: Props) {
  useBodyScrollLock(true);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      prev?.focus?.();
    };
  }, []);
  const canManage = !currentUser.is_managed && !currentUser.is_kids;

  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [view, setView] = useState<ModalView>({ kind: 'grid' });
  const [manageMode, setManageMode] = useState(false);

  // PIN prompt state when selecting a PIN-protected profile
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const pinInputRef = useRef<HTMLInputElement>(null);

  // Create / Edit managed profile form state
  const [formName, setFormName] = useState('');
  const [formAvatarIcon, setFormAvatarIcon] = useState('');
  const [formAvatarUrl, setFormAvatarUrl] = useState<string | undefined>(undefined);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [formIsKids, setFormIsKids] = useState(false);
  const [formMaxRating, setFormMaxRating] = useState('');
  const [formPin, setFormPin] = useState('');
  const [formClearPin, setFormClearPin] = useState(false);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const busy = Boolean(switchingId) || formBusy || deleting || photoBusy;

  async function refreshProfiles() {
    const res = await api.listProfiles();
    setProfiles(res.profiles);
  }

  useEffect(() => {
    let active = true;
    api
      .listProfiles()
      .then((res) => {
        if (!active) return;
        setProfiles(res.profiles);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Failed to load household profiles');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !busy) {
        if (view.kind !== 'grid') {
          returnToGrid();
        } else {
          onClose();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, view.kind, busy]);

  useEffect(() => {
    if (view.kind === 'pin') {
      requestAnimationFrame(() => pinInputRef.current?.focus());
    } else if (view.kind === 'create' || view.kind === 'edit') {
      requestAnimationFrame(() => nameInputRef.current?.focus());
    }
  }, [view]);

  function returnToGrid() {
    setView({ kind: 'grid' });
    setPin('');
    setPinError('');
    setFormError('');
    setConfirmDelete(false);
  }

  function openCreateForm() {
    setFormName('');
    setFormAvatarIcon(DEFAULT_PROFILE_ICON);
    setFormAvatarUrl(undefined);
    setPhotoError('');
    setFormIsKids(false);
    setFormMaxRating('');
    setFormPin('');
    setFormClearPin(false);
    setFormError('');
    setConfirmDelete(false);
    setView({ kind: 'create' });
  }

  function openEditForm(profile: ProfileSummary, startDelete = false) {
    setFormName(profile.display_name);
    setFormAvatarIcon(resolveProfileIcon(profile.avatar_icon));
    setFormAvatarUrl(profile.avatar_url);
    setPhotoError('');
    setFormIsKids(profile.is_kids);
    setFormMaxRating(profile.max_content_rating ?? '');
    setFormPin('');
    setFormClearPin(false);
    setFormError('');
    setConfirmDelete(startDelete && Boolean(profile.is_managed));
    setView({ kind: 'edit', profile });
  }

  async function performSwitch(profile: ProfileSummary, secret?: string, mode: SwitchAuthMode = 'pin') {
    setSwitchingId(profile.id);
    setError('');
    setPinError('');
    try {
      const res = await api.switchProfile({
        profile_id: profile.id,
        ...(secret ? (mode === 'owner_password' ? { password: secret } : { pin: secret }) : {}),
      });
      clearAllCaches();
      onSwitched(res.user);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Failed to switch profile';
      // The profile list may be out of date: if the server asks for a PIN or the owner's
      // approval we didn't expect, open the matching prompt instead of showing an error.
      const challenge = !secret ? switchAuthModeFromError(err) : null;
      if (challenge) {
        setPin('');
        setView({ kind: 'pin', profile, mode: challenge });
      } else if (view.kind === 'pin') {
        setPinError(msg);
        setPin('');
        requestAnimationFrame(() => pinInputRef.current?.focus());
      } else {
        setError(msg);
      }
    } finally {
      setSwitchingId(null);
    }
  }

  function handleSelectProfile(profile: ProfileSummary) {
    if (busy) return;
    if (manageMode) {
      if (profile.is_managed || profile.id === currentUser.id) {
        openEditForm(profile);
      }
      return;
    }
    if (profile.current) {
      onClose();
      return;
    }
    const mode = switchAuthModeFor(profile);
    if (mode) {
      setPin('');
      setPinError('');
      setView({ kind: 'pin', profile, mode });
      return;
    }
    performSwitch(profile);
  }

  function handlePinSubmit(e: FormEvent) {
    e.preventDefault();
    if (view.kind !== 'pin' || !pin.trim() || busy) return;
    performSwitch(view.profile, view.mode === 'owner_password' ? pin : pin.trim(), view.mode);
  }

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const trimmedName = formName.trim();
    if (!trimmedName) {
      setFormError('Display name is required.');
      return;
    }
    if (formPin.length > 0 && formPin.length < 4) {
      setFormError('PIN must be 4 to 8 digits.');
      return;
    }
    setFormBusy(true);
    setFormError('');
    try {
      await api.createProfile({
        display_name: trimmedName,
        avatar_icon: resolveProfileIcon(formAvatarIcon),
        is_kids: formIsKids,
        max_content_rating: formMaxRating || undefined,
        ...(formPin ? { pin: formPin } : {}),
      });
      await refreshProfiles();
      returnToGrid();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to create profile');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (view.kind !== 'edit' || busy) return;
    const trimmedName = formName.trim();
    if (!trimmedName) {
      setFormError('Display name is required.');
      return;
    }
    const isSelf = view.profile.id === currentUser.id;
    if (!isSelf && !formClearPin && formPin.length > 0 && formPin.length < 4) {
      setFormError('PIN must be 4 to 8 digits.');
      return;
    }
    setFormBusy(true);
    setFormError('');
    try {
      const resolvedIcon = resolveProfileIcon(formAvatarIcon);
      if (isSelf) {
        const updated = await api.updateUserProfile({
          display_name: trimmedName,
          avatar_icon: resolvedIcon,
        });
        onUserUpdated?.({
          ...currentUser,
          ...updated,
          display_name: updated.display_name,
          avatar_icon: updated.avatar_icon,
          avatar_url: formAvatarUrl,
        });
      } else {
        await api.updateProfile(view.profile.id, {
          display_name: trimmedName,
          avatar_icon: resolvedIcon,
          is_kids: formIsKids,
          max_content_rating: formMaxRating,
          ...(formClearPin ? { pin: '' } : formPin ? { pin: formPin } : {}),
        });
      }
      await refreshProfiles();
      returnToGrid();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to update profile');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleUploadProfilePhoto(file: File) {
    if (view.kind !== 'edit' || busy) return;
    const isSelf = view.profile.id === currentUser.id;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      if (isSelf) {
        const updated = await api.uploadAvatar(file);
        const nextUrl = updated.avatar_url ? withCacheBust(updated.avatar_url, Date.now()) : undefined;
        setFormAvatarUrl(nextUrl);
        setProfiles((prev) =>
          prev.map((p) =>
            p.id === currentUser.id
              ? { ...p, display_name: updated.display_name, avatar_icon: updated.avatar_icon, avatar_url: nextUrl }
              : p,
          ),
        );
        setView({
          kind: 'edit',
          profile: {
            ...view.profile,
            display_name: updated.display_name,
            avatar_icon: updated.avatar_icon,
            avatar_url: nextUrl,
          },
        });
        onUserUpdated?.({
          ...currentUser,
          ...updated,
          avatar_url: nextUrl,
          avatar_icon: updated.avatar_icon,
        });
      } else {
        const updated = await api.uploadProfileAvatar(view.profile.id, file);
        const nextUrl = updated.avatar_url ? withCacheBust(updated.avatar_url, Date.now()) : undefined;
        setFormAvatarUrl(nextUrl);
        setProfiles((prev) =>
          prev.map((p) => (p.id === updated.id ? { ...updated, avatar_url: nextUrl } : p)),
        );
        setView({ kind: 'edit', profile: { ...updated, avatar_url: nextUrl } });
      }
    } catch (err) {
      setPhotoError(err instanceof ApiError ? err.message : 'Failed to upload photo');
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleRemoveProfilePhoto() {
    if (view.kind !== 'edit' || busy) return;
    const isSelf = view.profile.id === currentUser.id;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      if (isSelf) {
        const updated = await api.deleteAvatar();
        setFormAvatarUrl(undefined);
        setProfiles((prev) =>
          prev.map((p) =>
            p.id === currentUser.id
              ? { ...p, display_name: updated.display_name, avatar_icon: updated.avatar_icon, avatar_url: undefined }
              : p,
          ),
        );
        setView({
          kind: 'edit',
          profile: {
            ...view.profile,
            display_name: updated.display_name,
            avatar_icon: updated.avatar_icon,
            avatar_url: undefined,
          },
        });
        onUserUpdated?.({
          ...currentUser,
          ...updated,
          avatar_url: undefined,
          avatar_icon: updated.avatar_icon,
        });
      } else {
        const updated = await api.deleteProfileAvatar(view.profile.id);
        setFormAvatarUrl(undefined);
        setProfiles((prev) =>
          prev.map((p) => (p.id === updated.id ? { ...updated, avatar_url: undefined } : p)),
        );
        setView({ kind: 'edit', profile: { ...updated, avatar_url: undefined } });
      }
    } catch (err) {
      setPhotoError(err instanceof ApiError ? err.message : 'Failed to remove photo');
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleDeleteProfile() {
    if (view.kind !== 'edit' || view.profile.id === currentUser.id || !view.profile.is_managed || busy) return;
    setDeleting(true);
    setFormError('');
    try {
      await api.deleteProfile(view.profile.id);
      const res = await api.listProfiles();
      setProfiles(res.profiles);
      if (res.profiles.length === 0) {
        setManageMode(false);
      }
      returnToGrid();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to delete profile');
    } finally {
      setDeleting(false);
    }
  }

  const editingSelf = view.kind === 'edit' && view.profile.id === currentUser.id;

  const headerTitle =
    view.kind === 'pin'
      ? view.mode === 'pin'
        ? `Enter PIN for ${view.profile.display_name}`
        : `Switch to ${view.profile.display_name}`
      : view.kind === 'create'
        ? 'Add Profile'
        : view.kind === 'edit'
          ? `Edit ${view.profile.display_name}`
          : manageMode
            ? 'Manage Profiles'
            : 'Switch Profile';

  const headerSubtitle =
    view.kind === 'grid'
      ? manageMode
        ? 'Edit your profile or manage household profiles.'
        : "Choose who's watching on this device."
      : view.kind === 'create'
        ? 'Create a household profile with its own watch history and ratings.'
        : undefined;

  const pinInvalid = !editingSelf && !formClearPin && formPin.length > 0 && formPin.length < 4;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-md flex items-center justify-center p-4 overscroll-contain"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-switcher-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-[24px] bg-surface border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] overflow-hidden"
      >
        <header className="flex items-center justify-between gap-3 px-6 pt-5 pb-4 border-b border-tone/[0.08]">
          <div className="flex items-center gap-2.5 min-w-0">
            {view.kind !== 'grid' ? (
              <button
                type="button"
                disabled={busy}
                onClick={returnToGrid}
                aria-label="Back to profiles"
                className="w-11 h-11 -ml-2.5 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </button>
            ) : (
              <Users className="w-5 h-5 text-ink-secondary shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <h2 id="profile-switcher-title" className="text-lg font-semibold tracking-[-0.02em] text-ink truncate">
                {headerTitle}
              </h2>
              {headerSubtitle && <p className="text-xs text-ink-secondary">{headerSubtitle}</p>}
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close"
            className="w-11 h-11 -mr-2.5 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </header>

        <div className="p-6 max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {view.kind === 'pin' ? (
            <form onSubmit={handlePinSubmit} className="space-y-5">
              <div className="flex flex-col items-center text-center gap-3">
                <div className="relative">
                  <ProfileAvatar
                    displayName={view.profile.display_name}
                    avatarUrl={view.profile.avatar_url}
                    avatarIcon={view.profile.avatar_icon}
                    size="xl"
                    decorative={false}
                  />
                  <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-surface border border-tone/15 grid place-items-center text-ink-secondary">
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                </div>
                <div>
                  <div className="text-base font-semibold text-ink">{view.profile.display_name}</div>
                  <p className="text-xs text-ink-secondary mt-0.5">
                    {view.mode === 'pin'
                      ? 'This profile is protected with a PIN.'
                      : view.mode === 'owner_pin'
                        ? 'Ask the account owner to enter their PIN to leave this profile.'
                        : 'Ask the account owner to enter their password to leave this profile.'}
                  </p>
                </div>
              </div>

              <div className="max-w-xs mx-auto space-y-3">
                {view.mode === 'owner_password' ? (
                  <input
                    ref={pinInputRef}
                    type="password"
                    autoComplete="off"
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                    placeholder="Account owner's password"
                    aria-label="Account owner's password"
                    className="w-full h-12 rounded-xl bg-canvas border border-tone/12 px-4 text-center text-base text-ink placeholder:text-sm placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                ) : (
                  <input
                    ref={pinInputRef}
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="off"
                    minLength={4}
                    maxLength={8}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder={view.mode === 'owner_pin' ? "Owner's PIN (4–8 digits)" : 'Enter PIN (4–8 digits)'}
                    aria-label={view.mode === 'owner_pin' ? "Account owner's PIN" : 'Profile PIN'}
                    className="w-full h-12 rounded-xl bg-canvas border border-tone/12 px-4 text-center text-lg tracking-[0.35em] tabular-nums text-ink placeholder:tracking-normal placeholder:text-sm placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  />
                )}

                {pinError && (
                  <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger text-center">
                    {pinError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={returnToGrid}
                    className="h-11 px-4 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={busy || (view.mode === 'owner_password' ? pin.length === 0 : pin.length < 4)}
                    className="inline-flex items-center justify-center gap-2 h-11 px-5 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                  >
                    {switchingId === view.profile.id && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                    Unlock &amp; Switch
                  </button>
                </div>
              </div>
            </form>
          ) : view.kind === 'create' || view.kind === 'edit' ? (
            <form
              onSubmit={view.kind === 'create' ? handleCreateSubmit : handleEditSubmit}
              className="space-y-4"
            >
              <div className="space-y-1.5">
                <label htmlFor="profile-display-name" className="block text-xs font-medium text-ink-secondary">
                  Display name
                </label>
                <input
                  ref={nameInputRef}
                  id="profile-display-name"
                  type="text"
                  required
                  maxLength={64}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Kids, Guest, Alex"
                  className="w-full h-11 rounded-xl bg-canvas border border-tone/12 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                />
              </div>

              <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-2.5">
                <div className="text-xs font-medium text-ink-secondary">
                  {view.kind === 'edit' ? 'Profile icon & photo' : 'Profile icon'}
                </div>
                <ProfileIconPicker
                  displayName={formName || (view.kind === 'edit' ? view.profile.display_name : '')}
                  value={formAvatarIcon}
                  onChange={setFormAvatarIcon}
                  avatarUrl={view.kind === 'edit' ? formAvatarUrl : undefined}
                  onUploadPhoto={view.kind === 'edit' ? handleUploadProfilePhoto : undefined}
                  onRemovePhoto={view.kind === 'edit' ? handleRemoveProfilePhoto : undefined}
                  photoBusy={photoBusy}
                  disabled={formBusy || deleting}
                  error={photoError}
                />
              </div>

              {!editingSelf && (
                <>
                  <div className="rounded-2xl bg-canvas border border-tone/[0.08] p-4 space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink">Kids profile</div>
                        <div className="text-xs text-ink-secondary mt-0.5 leading-relaxed">
                          Defaults to PG or lower and keeps the interface family-friendly.
                        </div>
                      </div>
                      <Switch
                        checked={formIsKids}
                        label="Kids profile"
                        onChange={(next) => {
                          setFormIsKids(next);
                          if (next && !formMaxRating) setFormMaxRating('PG');
                        }}
                      />
                    </div>

                    <div className="pt-3 border-t border-tone/[0.06] flex items-center justify-between gap-4">
                      <label htmlFor="profile-max-rating" className="text-sm font-medium text-ink">
                        Max content rating
                      </label>
                      <div className="relative">
                        <select
                          id="profile-max-rating"
                          value={formMaxRating}
                          onChange={(e) => setFormMaxRating(e.target.value)}
                          className="appearance-none h-11 rounded-xl bg-surface border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer"
                        >
                          {CONTENT_RATINGS.map((r) => (
                            <option key={r.value || 'unrestricted'} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
                          aria-hidden="true"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="profile-pin" className="block text-xs font-medium text-ink-secondary">
                        Profile PIN{' '}
                        <span className="text-ink-secondary font-normal">
                          {view.kind === 'edit' && view.profile.has_pin ? '(currently set)' : '(optional)'}
                        </span>
                      </label>
                      {view.kind === 'edit' && view.profile.has_pin && (
                        <div className="inline-flex items-center gap-2 text-xs text-ink-secondary">
                          <span>Clear PIN</span>
                          <Switch
                            checked={formClearPin}
                            label="Clear PIN"
                            onChange={(next) => {
                              setFormClearPin(next);
                              if (next) setFormPin('');
                            }}
                          />
                        </div>
                      )}
                    </div>
                    <input
                      id="profile-pin"
                      type="password"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      disabled={formClearPin}
                      maxLength={8}
                      value={formPin}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
                        setFormPin(digits);
                        if (digits) setFormClearPin(false);
                      }}
                      placeholder={
                        formClearPin
                          ? 'PIN will be removed on save'
                          : view.kind === 'edit' && view.profile.has_pin
                            ? 'Enter 4–8 digits to replace PIN'
                            : '4–8 digits (leave blank for none)'
                      }
                      className="w-full h-11 rounded-xl bg-canvas border border-tone/12 px-3.5 text-base sm:text-sm tabular-nums text-ink placeholder:text-ink-secondary disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    />
                  </div>
                </>
              )}

              {formError && (
                <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                  {formError}
                </div>
              )}

              {view.kind === 'edit' && !editingSelf && view.profile.is_managed && (
                <div className="pt-2 border-t border-tone/[0.08]">
                  {confirmDelete ? (
                    <div className="rounded-2xl bg-danger/10 border border-danger/25 p-4 space-y-3">
                      <p className="text-xs text-ink leading-relaxed">
                        Delete <span className="font-semibold">{view.profile.display_name}</span>? Their watch
                        history, preferences, and active sessions will be permanently removed.
                      </p>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={() => setConfirmDelete(false)}
                          className="h-11 px-4 rounded-full text-xs font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={deleting}
                          onClick={handleDeleteProfile}
                          className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-danger text-on-danger font-semibold text-xs disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          {deleting && <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />}
                          Delete Profile
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 h-11 px-3 -ml-3 rounded-full text-xs font-semibold text-danger hover:bg-danger/10 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Delete profile
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={returnToGrid}
                  className="h-11 px-5 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !formName.trim() || pinInvalid}
                  className="inline-flex items-center justify-center gap-2 h-11 px-6 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-50 text-on-accent font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  {formBusy && <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />}
                  {view.kind === 'create' ? 'Create Profile' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : loading ? (
            <div className="py-10 flex items-center justify-center gap-2.5 text-sm text-ink-secondary">
              <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
              Loading profiles…
            </div>
          ) : (
            <div className="space-y-4">
              {error && (
                <div role="alert" className="rounded-xl bg-danger/10 border border-danger/30 px-3.5 py-2.5 text-sm text-danger">
                  {error}
                </div>
              )}

              {profiles.length === 0 ? (
                <p className="py-8 text-center text-sm text-ink-secondary">
                  No household profiles are available to switch to.
                </p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {profiles.map((p) => {
                    const isSwitching = switchingId === p.id;
                    const isOwnProfile = p.id === currentUser.id;
                    const editableInManage = manageMode && (Boolean(p.is_managed) || isOwnProfile);
                    const deletableInManage = manageMode && Boolean(p.is_managed);
                    const lockedInManage = manageMode && !editableInManage;
                    return (
                      <div
                        key={p.id}
                        className={`group relative flex flex-col items-center gap-2.5 p-4 rounded-2xl border text-center transition-colors ${
                          lockedInManage
                            ? 'bg-canvas/50 border-tone/[0.06] opacity-60'
                            : p.current && !manageMode
                              ? 'bg-tone/[0.08] border-tone/30'
                              : 'bg-canvas border-tone/[0.08] hover:border-tone/22 hover:bg-tone/[0.04]'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={busy || lockedInManage}
                          onClick={() => handleSelectProfile(p)}
                          className="flex flex-col items-center gap-2.5 w-full min-w-0 cursor-pointer disabled:cursor-default rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          <div className="relative">
                            <ProfileAvatar
                              displayName={p.display_name}
                              avatarUrl={p.avatar_url}
                              avatarIcon={p.avatar_icon}
                              size="lg"
                              decorative={false}
                            />
                            {isSwitching && (
                              <span className="absolute inset-0 rounded-full bg-black/50 grid place-items-center">
                                <Loader2 className="w-5 h-5 text-white motion-safe:animate-spin" aria-hidden="true" />
                              </span>
                            )}
                            {!isSwitching && editableInManage && (
                              <span
                                title="Edit profile"
                                className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-accent text-on-accent grid place-items-center"
                              >
                                <Pencil className="w-3 h-3" aria-hidden="true" />
                              </span>
                            )}
                            {!isSwitching && !manageMode && !p.current && switchAuthModeFor(p) && (
                              <span
                                title={p.switch_requires && p.switch_requires !== 'pin' ? "Needs the account owner's approval" : 'PIN protected'}
                                className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-surface border border-tone/15 grid place-items-center text-ink-secondary"
                              >
                                <Lock className="w-3 h-3" aria-hidden="true" />
                              </span>
                            )}
                            {!isSwitching && !manageMode && p.current && (
                              <span
                                title="Current profile"
                                className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-accent text-on-accent grid place-items-center"
                              >
                                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                              </span>
                            )}
                          </div>

                          <div className="w-full min-w-0 space-y-1">
                            <div className="text-sm font-semibold text-ink truncate">{p.display_name}</div>
                            <div className="flex items-center justify-center gap-1 flex-wrap min-h-[18px]">
                              {p.current && !manageMode && (
                                <span className="px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-medium text-ink">
                                  Active
                                </span>
                              )}
                              {manageMode && !p.is_managed && (
                                <span className="px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-medium text-ink">
                                  Owner
                                </span>
                              )}
                              {p.is_kids && (
                                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-tone/12 text-[11px] font-semibold text-ink">
                                  <Shield className="w-2.5 h-2.5" aria-hidden="true" />
                                  Kids
                                </span>
                              )}
                              {p.max_content_rating && !p.is_kids && (
                                <span className="px-2 py-0.5 rounded-full bg-elevated border border-tone/10 text-[11px] font-medium tabular-nums text-ink-secondary">
                                  ≤ {p.max_content_rating}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        {editableInManage && (
                          <div className="flex items-center gap-1 pt-1.5 border-t border-tone/[0.06] w-full justify-center">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditForm(p)}
                              className="inline-flex items-center gap-1 h-11 px-3 rounded-full text-xs font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                              Edit
                            </button>
                            {deletableInManage && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openEditForm(p, true)}
                                aria-label={`Delete ${p.display_name}`}
                                className="inline-flex items-center gap-1 h-11 px-3 rounded-full text-xs font-medium text-ink-secondary hover:text-danger hover:bg-danger/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                              >
                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                                Delete
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {canManage && (
                <div className="flex items-center justify-between gap-2 pt-3 border-t border-tone/[0.08]">
                  <div>
                    {profiles.length > 0 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setManageMode((v) => !v)}
                        className="h-11 px-4 -ml-4 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        {manageMode ? 'Done' : 'Manage profiles'}
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={openCreateForm}
                    className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.1] hover:bg-tone/[0.16] text-sm font-semibold text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <Plus className="w-4 h-4" aria-hidden="true" />
                    Add profile
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
