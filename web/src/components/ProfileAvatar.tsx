import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Loader2, Trash2, Upload } from 'lucide-react';
import {
  ACCEPTED_AVATAR_TYPES,
  MAX_AVATAR_BYTES,
  PROFILE_ICONS,
  profileIconSrc,
  resolveProfileIcon,
} from '../lib/profileIcons';

export type ProfileAvatarSize = 'sm' | 'md' | 'lg' | 'xl';

const SIZE_CLASSES: Record<ProfileAvatarSize, { box: string; text: string }> = {
  sm: { box: 'w-8 h-8', text: 'text-[13px]' },
  md: { box: 'w-12 h-12', text: 'text-base' },
  lg: { box: 'w-16 h-16', text: 'text-xl' },
  xl: { box: 'w-20 h-20', text: 'text-2xl' },
};

function initialFor(displayName?: string, username?: string): string {
  const src = (displayName ?? '').trim() || (username ?? '').trim();
  return (src[0] ?? '?').toUpperCase();
}

export interface ProfileAvatarProps {
  displayName?: string;
  username?: string;
  avatarUrl?: string;
  avatarIcon?: string;
  size?: ProfileAvatarSize;
  className?: string;
  decorative?: boolean;
}

/**
 * Circular profile avatar rendered in priority order:
 * custom photo (`avatarUrl`) -> illustrated Lune celestial avatar (`avatarIcon`, defaulting to
 * `lunar_horizon`) -> monogram initial only if the image fails to load.
 */
export function ProfileAvatar({
  displayName,
  username,
  avatarUrl,
  avatarIcon,
  size = 'sm',
  className = '',
  decorative = true,
}: ProfileAvatarProps) {
  const [customFailed, setCustomFailed] = useState(false);
  const [presetFailed, setPresetFailed] = useState(false);

  useEffect(() => {
    setCustomFailed(false);
  }, [avatarUrl]);

  useEffect(() => {
    setPresetFailed(false);
  }, [avatarIcon]);

  const dims = SIZE_CLASSES[size];
  const altText = decorative ? '' : displayName || username || 'Profile avatar';
  const useCustom = Boolean(avatarUrl) && !customFailed;
  const imgSrc = useCustom ? avatarUrl : !presetFailed ? profileIconSrc(avatarIcon) : null;

  return (
    <span
      aria-hidden={decorative ? 'true' : undefined}
      className={`shrink-0 ${dims.box} rounded-full overflow-hidden bg-elevated border border-tone/12 inline-grid place-items-center font-semibold text-ink select-none ${dims.text} ${className}`}
    >
      {imgSrc ? (
        <img
          src={imgSrc}
          alt={altText}
          aria-hidden={decorative ? 'true' : undefined}
          onError={() => {
            if (useCustom) {
              setCustomFailed(true);
            } else {
              setPresetFailed(true);
            }
          }}
          className="w-full h-full object-cover"
        />
      ) : (
        initialFor(displayName, username)
      )}
    </span>
  );
}

export interface ProfileIconPickerProps {
  displayName?: string;
  username?: string;
  value: string;
  onChange: (icon: string) => void;
  avatarUrl?: string;
  onUploadPhoto?: (file: File) => void | Promise<void>;
  onRemovePhoto?: () => void | Promise<void>;
  photoBusy?: boolean;
  disabled?: boolean;
  error?: string;
}

/**
 * Reusable selector for choosing one of the 10 illustrated Lune celestial avatars,
 * with optional Upload Photo / Remove Photo controls.
 */
export function ProfileIconPicker({
  displayName,
  username,
  value,
  onChange,
  avatarUrl,
  onUploadPhoto,
  onRemovePhoto,
  photoBusy = false,
  disabled = false,
  error,
}: ProfileIconPickerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [localError, setLocalError] = useState('');
  const resolvedValue = resolveProfileIcon(value);
  const busy = disabled || photoBusy;
  const shownError = localError || error;

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onUploadPhoto) return;
    setLocalError('');
    if (file.type && !ACCEPTED_AVATAR_TYPES.includes(file.type as (typeof ACCEPTED_AVATAR_TYPES)[number])) {
      setLocalError('Please choose a PNG, JPEG, or WebP image.');
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setLocalError('Photo must be 2 MB or smaller.');
      return;
    }
    void onUploadPhoto(file);
  }

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center gap-3.5">
        <ProfileAvatar
          displayName={displayName}
          username={username}
          avatarUrl={avatarUrl}
          avatarIcon={resolvedValue}
          size="md"
        />
        <div className="min-w-0 flex-1 space-y-1">
          {onUploadPhoto ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLocalError('');
                    fileInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-elevated hover:bg-hairline border border-tone/12 text-xs font-medium text-ink transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                >
                  {photoBusy ? (
                    <Loader2 className="w-3.5 h-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {avatarUrl ? 'Change photo' : 'Upload photo'}
                </button>
                {avatarUrl && onRemovePhoto && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setLocalError('');
                      void onRemovePhoto();
                    }}
                    className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-danger/10 hover:bg-danger/20 border border-danger/25 text-xs font-medium text-danger transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    Remove photo
                  </button>
                )}
              </div>
              <p className="text-xs text-ink-secondary">
                {avatarUrl
                  ? 'Using custom photo. Remove it to display your selected Lune avatar below.'
                  : 'PNG, JPEG, or WebP up to 2 MB — or choose a Lune avatar below.'}
              </p>
            </>
          ) : (
            <p className="text-xs text-ink-secondary">
              Choose a Lune avatar below. You can upload a custom photo after creating the profile.
            </p>
          )}
        </div>
      </div>

      <div
        role="group"
        aria-label="Lune profile avatars"
        className="flex flex-wrap gap-3"
      >
        {PROFILE_ICONS.map((opt) => {
          const active = !avatarUrl && resolvedValue === opt.id;
          const selectedUnderPhoto = Boolean(avatarUrl) && resolvedValue === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={busy}
              aria-pressed={resolvedValue === opt.id}
              aria-label={opt.label}
              title={opt.label}
              onClick={() => onChange(opt.id)}
              className={`group relative w-14 shrink-0 aspect-square rounded-full overflow-hidden border transition-all cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                active
                  ? 'border-accent ring-2 ring-accent ring-offset-2 ring-offset-surface scale-[1.03]'
                  : selectedUnderPhoto
                    ? 'border-tone/40 ring-1 ring-tone/40 ring-offset-1 ring-offset-surface opacity-75 hover:opacity-100'
                    : 'border-tone/15 opacity-85 hover:opacity-100 hover:border-tone/40 hover:scale-[1.03]'
              }`}
            >
              <img
                src={profileIconSrc(opt.id)}
                alt=""
                aria-hidden="true"
                className="w-full h-full object-cover"
              />
            </button>
          );
        })}
      </div>

      {shownError && (
        <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-xs text-danger">
          {shownError}
        </div>
      )}
    </div>
  );
}
