import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Copy,
  Info,
  KeyRound,
  Languages,
  Palette,
  PlayCircle,
  ShieldCheck,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { encode as encodeQR } from 'uqr';
import {
  api,
  ApiError,
  withCacheBust,
  type PosterBadge,
  type RatingSource,
  type SubtitleStyle,
  type TOTPSetupResponse,
  type AutoSkipMode,
  type AnimeAudioMode,
  type TogetherInvitePolicy,
  type UserPreferences,
} from '../lib/api';
import { POSTER_BADGE_OPTIONS } from '../lib/posterBadges';
import {
  activeRatingSources,
  DEFAULT_RATING_SOURCES,
  RATING_SOURCE_OPTIONS,
  useAvailableRatingSources,
} from '../lib/ratingSources';
import { resolveSubtitleStyle } from '../lib/subtitleStyle';
import { useBodyScrollLock } from '../lib/useBodyScrollLock';
import { AUTO_SKIP_DEFAULTS, SKIP_COUNTDOWN_SECONDS, normalizeAutoSkip } from '../lib/skipSegments';
import { copyText } from '../lib/clipboard';
import { LuneMark } from './LuneMark';
import { ProfileIconPicker } from './ProfileAvatar';
import { SubtitleStyleControls } from './SubtitleStyleControls';
import { ThemeSwitcher } from './ThemeSwitcher';
import { WatchStateImportModal } from './WatchStateImportModal';
import { Switch } from './Switch';

interface Props {
  displayName: string;
  username?: string;
  avatarUrl?: string;
  avatarIcon?: string;
  initialPrefs?: UserPreferences;
  isManaged?: boolean;
  serverVersion?: string;
  tagline?: string;
  onClose: () => void;
  onSaved: (displayName: string, prefs: UserPreferences) => void;
  onAvatarChanged?: (avatar: { avatar_url?: string; avatar_icon?: string }) => void;
  onWatchStateImported?: () => void;
  onOpenProfiles?: () => void;
  watchTogetherEnabled?: boolean;
  onOpenWatchTogether?: () => void;
}

const LANGUAGES = [
  { code: '', label: "File's default track" },
  { code: 'ja', label: 'Japanese (日本語)' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'ko', label: 'Korean' },
  { code: 'zh', label: 'Chinese' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
];

type SectionId = 'playback' | 'languages' | 'appearance' | 'account' | 'about';

const SECTIONS: { id: SectionId; label: string; description: string; icon: LucideIcon }[] = [
  {
    id: 'playback',
    label: 'Playback',
    description: 'Autoplay, chapter markers, and skipping intros & credits.',
    icon: PlayCircle,
  },
  {
    id: 'languages',
    label: 'Audio & Subtitles',
    description: 'Default tracks, anime Sub/Dub behaviour, and how subtitles look.',
    icon: Languages,
  },
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Theme, poster badges, and how Home groups your shows.',
    icon: Palette,
  },
  {
    id: 'account',
    label: 'Account & Security',
    description: 'Display name, profile icon & photo, PIN, two-factor authentication, and watch history.',
    icon: UserRound,
  },
  {
    id: 'about',
    label: 'About',
    description: 'Version information, metadata sources, and third-party credits.',
    icon: Info,
  },
];

const selectClass =
  'appearance-none w-full h-11 rounded-xl bg-surface border border-tone/12 pl-3.5 pr-10 text-base sm:text-sm text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 cursor-pointer';
const inputClass =
  'h-11 rounded-xl bg-surface border border-tone/12 px-3.5 text-base sm:text-sm text-ink placeholder:text-ink-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

function SelectWrap({ className = '', children }: { className?: string; children: ReactNode }) {
  return (
    <div className={`relative ${className}`}>
      {children}
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-secondary"
        aria-hidden="true"
      />
    </div>
  );
}

/** 2FA fields live inside the preferences form; Enter there must not save preferences. */
function noSubmitOnEnter(e: ReactKeyboardEvent<HTMLInputElement>) {
  if (e.key === 'Enter') e.preventDefault();
}

/** A titled card of settings rows separated by hairlines. */
function SettingsGroup({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      {title && (
        <h3 className="px-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-secondary">{title}</h3>
      )}
      <div className="rounded-2xl bg-canvas border border-tone/[0.08] divide-y divide-tone/[0.06]">{children}</div>
      {footer && <p className="px-1 text-xs text-ink-secondary leading-relaxed">{footer}</p>}
    </section>
  );
}

/** One setting: title and description on the left, its control on the right. `stacked` puts its children (chips, pickers) below, full width; a small control such as "Hide all" stays top-right. */
function SettingRow({
  title,
  description,
  control,
  stacked = false,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  stacked?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="px-4 py-3.5 space-y-3">
      <div
        className={
          stacked
            ? 'flex items-start justify-between gap-4'
            : 'flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-6'
        }
      >
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-ink">{title}</div>
          {description && <div className="text-xs text-ink-secondary mt-0.5 leading-relaxed">{description}</div>}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children}
    </div>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="px-4 py-3.5 flex items-center justify-between gap-6">
      <div className="min-w-0">
        <div className="text-sm font-medium text-ink">{title}</div>
        <div className="text-xs text-ink-secondary mt-0.5 leading-relaxed">{description}</div>
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

function PresetCard({
  active,
  title,
  detail,
  onClick,
}: {
  active: boolean;
  title: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-2xl border px-4 py-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
        active
          ? 'bg-tone/12 border-tone/35 text-ink'
          : 'bg-surface border-tone/[0.08] text-ink-secondary hover:text-ink hover:bg-tone/[0.04]'
      }`}
    >
      <div className="text-sm font-semibold flex items-center justify-between gap-2">
        <span>{title}</span>
        {active && <Check className="w-4 h-4 text-ink shrink-0" aria-hidden="true" />}
      </div>
      <div className="text-xs text-ink-secondary mt-0.5">{detail}</div>
    </button>
  );
}

export function PreferencesModal({
  displayName,
  username,
  avatarUrl: initialAvatarUrl,
  avatarIcon: initialAvatarIcon,
  initialPrefs,
  isManaged: initialIsManaged = false,
  serverVersion,
  tagline,
  onClose,
  onSaved,
  onAvatarChanged,
  onWatchStateImported,
  onOpenProfiles,
  watchTogetherEnabled = false,
  onOpenWatchTogether,
}: Props) {
  useBodyScrollLock(true);
  const [section, setSection] = useState<SectionId>('playback');
  const [name, setName] = useState(displayName);
  const [avatarUrl, setAvatarUrl] = useState<string | undefined>(initialAvatarUrl);
  const [avatarIcon, setAvatarIcon] = useState(initialAvatarIcon ?? '');
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState('');
  const avatarTouchedRef = useRef(false);
  // The server's preferences PATCH replaces the whole object, so saves start from the
  // last-known preferences and fields this modal doesn't edit (max_bitrate, future ones) survive.
  const [basePrefs, setBasePrefs] = useState<UserPreferences | undefined>(initialPrefs);
  const [audioLang, setAudioLang] = useState(initialPrefs?.audio_language ?? '');
  const [subLang, setSubLang] = useState(initialPrefs?.subtitle_language ?? 'en');
  const [subsEnabled, setSubsEnabled] = useState(initialPrefs?.subtitles_enabled ?? false);
  const [animeAudio, setAnimeAudio] = useState<AnimeAudioMode>(initialPrefs?.anime_audio ?? 'subbed');
  const [autoplayNext, setAutoplayNext] = useState(initialPrefs?.autoplay_next ?? true);
  const [combineNextUp, setCombineNextUp] = useState(initialPrefs?.combine_next_up ?? true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    initialPrefs?.notifications_enabled ?? true,
  );
  const [showChapterMarkers, setShowChapterMarkers] = useState(
    initialPrefs?.show_chapter_markers ?? true,
  );
  const [posterBadges, setPosterBadges] = useState<PosterBadge[]>(initialPrefs?.poster_badges ?? []);
  const [ratingSources, setRatingSources] = useState<RatingSource[]>(
    initialPrefs?.rating_sources ?? DEFAULT_RATING_SOURCES,
  );
  const availableRatingSources = useAvailableRatingSources();
  const [autoSkipIntro, setAutoSkipIntro] = useState<AutoSkipMode>(
    normalizeAutoSkip(initialPrefs?.auto_skip_intro, AUTO_SKIP_DEFAULTS.intro),
  );
  const [autoSkipRecap, setAutoSkipRecap] = useState<AutoSkipMode>(
    normalizeAutoSkip(initialPrefs?.auto_skip_recap, AUTO_SKIP_DEFAULTS.recap),
  );
  const [autoSkipCredits, setAutoSkipCredits] = useState<AutoSkipMode>(
    normalizeAutoSkip(initialPrefs?.auto_skip_credits, AUTO_SKIP_DEFAULTS.credits),
  );
  const [subStyle, setSubStyle] = useState<SubtitleStyle>(() => resolveSubtitleStyle(initialPrefs?.subtitle_style));
  const subStyleTouchedRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Watch Together invite policy (loaded on demand when enabled)
  const [togetherPolicy, setTogetherPolicy] = useState<TogetherInvitePolicy | null>(null);
  const [togetherPolicyBusy, setTogetherPolicyBusy] = useState(false);
  const [togetherPolicyError, setTogetherPolicyError] = useState('');

  useEffect(() => {
    if (!watchTogetherEnabled) return;
    let cancelled = false;
    api
      .getTogetherPeople()
      .then((res) => {
        if (!cancelled) setTogetherPolicy(res.invite_policy);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [watchTogetherEnabled]);

  const handleTogetherPolicyChange = async (next: TogetherInvitePolicy) => {
    const prev = togetherPolicy;
    setTogetherPolicy(next);
    setTogetherPolicyBusy(true);
    setTogetherPolicyError('');
    try {
      await api.setTogetherInvitePolicy(next);
    } catch (e) {
      setTogetherPolicy(prev);
      setTogetherPolicyError(e instanceof ApiError ? e.message : 'Failed to save Watch Together setting.');
    } finally {
      setTogetherPolicyBusy(false);
    }
  };

  // Two-Factor Authentication (TOTP) state
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpSetup, setTotpSetup] = useState<TOTPSetupResponse | null>(null);
  const [totpDisabling, setTotpDisabling] = useState(false);
  const [totpPassword, setTotpPassword] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [showManualKey, setShowManualKey] = useState(false);
  const totpSectionRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);

  // Profile PIN state
  const [hasPin, setHasPin] = useState(false);
  const [isKids, setIsKids] = useState(false);
  const [isManaged, setIsManaged] = useState(initialIsManaged);
  const [pinMode, setPinMode] = useState<'idle' | 'set' | 'clear'>('idle');
  const [pinNew, setPinNew] = useState('');
  const [pinCurrent, setPinCurrent] = useState('');
  // Owners who forgot their PIN can prove it's them with their password instead.
  const [pinUsePassword, setPinUsePassword] = useState(false);
  const [pinPassword, setPinPassword] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinError, setPinError] = useState('');
  const [pinNotice, setPinNotice] = useState('');

  // Watch state importer modal
  const [showImporter, setShowImporter] = useState(false);

  const qrMatrix = useMemo(() => {
    if (!totpSetup?.otpauth_url) return null;
    return encodeQR(totpSetup.otpauth_url, { ecc: 'M', border: 2 });
  }, [totpSetup?.otpauth_url]);

  const activeSection = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    return () => {
      prev?.focus?.();
    };
  }, []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    const scrollActiveTab = () => {
      navRef.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView({ inline: 'center', block: 'nearest' });
    };
    scrollActiveTab();
    window.addEventListener('resize', scrollActiveTab);
    return () => window.removeEventListener('resize', scrollActiveTab);
  }, [section]);

  useEffect(() => {
    if (totpSetup || totpDisabling || (recoveryCodes && recoveryCodes.length > 0)) {
      requestAnimationFrame(() => {
        totpSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  }, [totpSetup, totpDisabling, recoveryCodes, showManualKey]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !showImporter) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, showImporter]);

  useEffect(() => {
    api
      .getUserProfile()
      .then((profile) => {
        setName(profile.display_name);
        if (!avatarTouchedRef.current) {
          setAvatarIcon(profile.avatar_icon ?? '');
          if (!profile.avatar_url) {
            setAvatarUrl(undefined);
          } else if (!initialAvatarUrl) {
            setAvatarUrl(profile.avatar_url);
          }
        }
        setBasePrefs(profile.preferences);
        setAudioLang(profile.preferences.audio_language ?? '');
        setSubLang(profile.preferences.subtitle_language ?? 'en');
        setSubsEnabled(Boolean(profile.preferences.subtitles_enabled));
        setAnimeAudio(profile.preferences.anime_audio ?? 'subbed');
        setAutoplayNext(profile.preferences.autoplay_next ?? true);
        setCombineNextUp(profile.preferences.combine_next_up ?? true);
        setNotificationsEnabled(profile.preferences.notifications_enabled ?? true);
        setShowChapterMarkers(profile.preferences.show_chapter_markers ?? true);
        setPosterBadges(profile.preferences.poster_badges ?? []);
        setRatingSources(profile.preferences.rating_sources ?? DEFAULT_RATING_SOURCES);
        setAutoSkipIntro(normalizeAutoSkip(profile.preferences.auto_skip_intro, AUTO_SKIP_DEFAULTS.intro));
        setAutoSkipRecap(normalizeAutoSkip(profile.preferences.auto_skip_recap, AUTO_SKIP_DEFAULTS.recap));
        setAutoSkipCredits(normalizeAutoSkip(profile.preferences.auto_skip_credits, AUTO_SKIP_DEFAULTS.credits));
        if (!subStyleTouchedRef.current) setSubStyle(resolveSubtitleStyle(profile.preferences.subtitle_style));
        setTotpEnabled(Boolean(profile.totp_enabled));
        setTotpRequired(Boolean(profile.totp_required));
        setHasPin(Boolean(profile.has_pin));
        setIsKids(Boolean(profile.is_kids));
        setIsManaged(Boolean(profile.is_managed));
      })
      .catch(() => {});
  }, []);

  async function handleSelectAvatarIcon(nextIcon: string) {
    const prevIcon = avatarIcon;
    avatarTouchedRef.current = true;
    setAvatarIcon(nextIcon);
    setAvatarBusy(true);
    setAvatarError('');
    try {
      const updated = await api.updateUserProfile({ avatar_icon: nextIcon });
      const resolvedIcon = updated.avatar_icon ?? '';
      setAvatarIcon(resolvedIcon);
      onAvatarChanged?.({ avatar_url: avatarUrl, avatar_icon: updated.avatar_icon });
    } catch (err) {
      setAvatarIcon(prevIcon);
      setAvatarError(err instanceof ApiError ? err.message : 'Failed to update profile icon');
    } finally {
      setAvatarBusy(false);
    }
  }

  async function handleUploadAvatar(file: File) {
    avatarTouchedRef.current = true;
    setAvatarBusy(true);
    setAvatarError('');
    try {
      const updated = await api.uploadAvatar(file);
      const nextUrl = updated.avatar_url ? withCacheBust(updated.avatar_url, Date.now()) : undefined;
      setAvatarUrl(nextUrl);
      onAvatarChanged?.({ avatar_url: nextUrl, avatar_icon: updated.avatar_icon });
    } catch (err) {
      setAvatarError(err instanceof ApiError ? err.message : 'Failed to upload profile photo');
    } finally {
      setAvatarBusy(false);
    }
  }

  async function handleRemoveAvatar() {
    avatarTouchedRef.current = true;
    setAvatarBusy(true);
    setAvatarError('');
    try {
      const updated = await api.deleteAvatar();
      setAvatarUrl(undefined);
      onAvatarChanged?.({ avatar_url: undefined, avatar_icon: updated.avatar_icon });
    } catch (err) {
      setAvatarError(err instanceof ApiError ? err.message : 'Failed to remove profile photo');
    } finally {
      setAvatarBusy(false);
    }
  }

  // The server needs the current PIN (or, for owners, the account password) to change or clear an existing PIN.
  function pinProof(): { current_pin?: string; current_password?: string } {
    if (!hasPin) return {};
    if (pinUsePassword && pinPassword) return { current_password: pinPassword };
    return pinCurrent.trim() ? { current_pin: pinCurrent.trim() } : {};
  }

  const pinProofReady = !hasPin || (pinUsePassword ? pinPassword.length > 0 : pinCurrent.trim().length >= 4);

  function resetPinProof() {
    setPinCurrent('');
    setPinPassword('');
    setPinUsePassword(false);
  }

  const pinProofInput = (extraClass: string) =>
    pinUsePassword ? (
      <input
        type="password"
        value={pinPassword}
        onChange={(e) => setPinPassword(e.target.value)}
        onKeyDown={noSubmitOnEnter}
        placeholder="Account password"
        autoComplete="current-password"
        className={`${inputClass} ${extraClass}`}
      />
    ) : (
      <input
        type="password"
        inputMode="numeric"
        value={pinCurrent}
        onChange={(e) => setPinCurrent(e.target.value.replace(/\D/g, '').slice(0, 8))}
        onKeyDown={noSubmitOnEnter}
        placeholder="Current PIN"
        autoComplete="off"
        className={`${inputClass} ${extraClass} tabular-nums`}
      />
    );

  const pinProofToggle = !isManaged && hasPin && (
    <button
      type="button"
      onClick={() => {
        setPinUsePassword((v) => !v);
        setPinCurrent('');
        setPinPassword('');
        setPinError('');
      }}
      className="inline-flex items-center min-h-11 px-2 -ml-2 rounded-full text-xs text-ink-secondary hover:text-ink underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
    >
      {pinUsePassword ? 'Use current PIN instead' : 'Forgot your PIN? Use your password'}
    </button>
  );

  async function handleSavePIN() {
    setPinError('');
    setPinNotice('');
    setPinBusy(true);
    try {
      const res = await api.setOwnPIN({ pin: pinNew.trim(), ...pinProof() });
      setHasPin(res.has_pin);
      setPinMode('idle');
      setPinNew('');
      resetPinProof();
      setPinNotice('Profile PIN saved.');
    } catch (err) {
      setPinError(err instanceof ApiError ? err.message : 'Failed to save PIN');
    } finally {
      setPinBusy(false);
    }
  }

  async function handleClearPIN() {
    setPinError('');
    setPinNotice('');
    setPinBusy(true);
    try {
      const res = await api.setOwnPIN({ pin: '', ...pinProof() });
      setHasPin(res.has_pin);
      setPinMode('idle');
      setPinNew('');
      resetPinProof();
      setPinNotice('Profile PIN cleared.');
    } catch (err) {
      setPinError(err instanceof ApiError ? err.message : 'Failed to clear PIN');
    } finally {
      setPinBusy(false);
    }
  }

  async function handleStartTOTP() {
    setTotpError('');
    setTotpBusy(true);
    try {
      const setup = await api.beginTOTPSetup();
      setTotpSetup(setup);
      setShowManualKey(false);
      setTotpPassword('');
      setTotpCode('');
      setRecoveryCodes(null);
    } catch (err) {
      setTotpError(err instanceof ApiError ? err.message : 'Failed to start 2FA setup');
    } finally {
      setTotpBusy(false);
    }
  }

  async function handleEnableTOTP() {
    setTotpError('');
    setTotpBusy(true);
    try {
      const res = await api.enableTOTP({ password: totpPassword, code: totpCode.trim() });
      setTotpEnabled(res.enabled);
      setRecoveryCodes(res.recovery_codes);
      setTotpSetup(null);
      setTotpPassword('');
      setTotpCode('');
    } catch (err) {
      setTotpError(err instanceof ApiError ? err.message : 'Failed to enable 2FA');
    } finally {
      setTotpBusy(false);
    }
  }

  async function handleDisableTOTP() {
    setTotpError('');
    setTotpBusy(true);
    try {
      await api.disableTOTP({ password: totpPassword, code: totpCode.trim() });
      setTotpEnabled(false);
      setTotpDisabling(false);
      setTotpPassword('');
      setTotpCode('');
      setRecoveryCodes(null);
    } catch (err) {
      setTotpError(err instanceof ApiError ? err.message : 'Failed to disable 2FA');
    } finally {
      setTotpBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const prefs: UserPreferences = {
        ...basePrefs,
        audio_language: audioLang || undefined,
        subtitle_language: subLang || undefined,
        subtitles_enabled: subsEnabled,
        anime_audio: animeAudio,
        autoplay_next: autoplayNext,
        combine_next_up: combineNextUp,
        notifications_enabled: notificationsEnabled,
        show_chapter_markers: showChapterMarkers,
        poster_badges: posterBadges,
        rating_sources: ratingSources,
        auto_skip_intro: autoSkipIntro,
        auto_skip_recap: autoSkipRecap,
        auto_skip_credits: autoSkipCredits,
        subtitle_style: subStyle,
      };
      const updated = await api.updateUserProfile({
        display_name: name.trim() || displayName,
        preferences: prefs,
      });
      onSaved(updated.display_name, updated.preferences);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save preferences');
    } finally {
      setSaving(false);
    }
  }

  const skipSelect = (label: string, value: AutoSkipMode, setValue: (v: AutoSkipMode) => void) => (
    <SelectWrap className="w-full sm:w-56">
      <select
        value={value}
        onChange={(e) => setValue(e.target.value as AutoSkipMode)}
        aria-label={label}
        className={selectClass}
      >
        <option value="off">Off</option>
        <option value="countdown">After {SKIP_COUNTDOWN_SECONDS} seconds</option>
        <option value="instant">Instantly</option>
      </select>
    </SelectWrap>
  );

  const handleTabKeyDown = (idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % SECTIONS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = SECTIONS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setSection(SECTIONS[nextIdx].id);
      const tabs = navRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      tabs?.[nextIdx]?.focus();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="prefs-title"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full h-dvh sm:h-[min(900px,88dvh)] sm:max-w-4xl flex flex-col sm:flex-row overflow-hidden sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)]"
      >
        {/* Section rail (sm+) / tab strip (mobile) */}
        <aside className="shrink-0 sm:w-60 border-b sm:border-b-0 sm:border-r border-tone/[0.08] bg-canvas/40 flex flex-col">
          <div className="flex items-center justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-3 sm:px-5 sm:pt-6 sm:pb-4">
            <div className="min-w-0">
              <h2 id="prefs-title" className="text-[22px] font-bold tracking-[-0.025em] text-ink">
                Settings
              </h2>
              <p className="text-xs text-ink-secondary truncate mt-0.5">{name.trim() || displayName}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="sm:hidden w-11 h-11 -mr-1.5 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <nav
            ref={navRef}
            role="tablist"
            aria-label="Preference sections"
            className="lune-chip-row sm:[mask-image:none]! sm:[-webkit-mask-image:none]! flex sm:flex-col gap-1 overflow-x-auto overscroll-contain no-scrollbar pl-3 pr-10 sm:px-3 pb-3 sm:pb-4"
          >
            {SECTIONS.map((s, idx) => {
              const Icon = s.icon;
              const active = s.id === section;
              return (
                <button
                  key={s.id}
                  id={`prefs-tab-${s.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="prefs-panel"
                  tabIndex={active ? 0 : -1}
                  onClick={() => setSection(s.id)}
                  onKeyDown={(e) => handleTabKeyDown(idx, e)}
                  className={`flex items-center gap-2.5 px-3 min-h-11 rounded-xl text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                    active ? 'bg-tone/12 text-ink font-semibold' : 'font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.06]'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-ink' : 'text-ink-secondary'}`} aria-hidden="true" />
                  {s.label}
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Active section */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <header className="hidden sm:flex items-start justify-between gap-4 px-8 pt-6 pb-4">
            <div>
              <h3 className="text-lg font-semibold tracking-[-0.02em] text-ink">{activeSection.label}</h3>
              <p className="text-sm text-ink-secondary mt-0.5">{activeSection.description}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="w-11 h-11 -mr-2 -mt-1 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </header>

          <div
            ref={contentRef}
            id="prefs-panel"
            role="tabpanel"
            aria-labelledby={`prefs-tab-${section}`}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-8 sm:pt-2 sm:pb-6 space-y-6"
          >
            {section === 'playback' && (
              <>
                <SettingsGroup title="Player">
                  <ToggleRow
                    title="Autoplay next episode"
                    description="Advance through the Up Next countdown when an episode finishes."
                    checked={autoplayNext}
                    onChange={setAutoplayNext}
                  />
                  <ToggleRow
                    title="Show chapter markers"
                    description="Draw chapter tick marks on the progress bar. Skip buttons still appear when off."
                    checked={showChapterMarkers}
                    onChange={setShowChapterMarkers}
                  />
                </SettingsGroup>

                <SettingsGroup
                  title="Skip intros & credits"
                  footer={
                    <>
                      Skip automatically, or Off to just show the Skip button. Timestamps come from the file&apos;s
                      chapters or community data from TheIntroDB and IntroDB. Movie credits are never skipped automatically. Synced
                      to all your devices.
                    </>
                  }
                >
                  <SettingRow title="Skip intro" control={skipSelect('Skip intro', autoSkipIntro, setAutoSkipIntro)} />
                  <SettingRow title="Skip recap" control={skipSelect('Skip recap', autoSkipRecap, setAutoSkipRecap)} />
                  <SettingRow
                    title="Skip credits"
                    description="Episodes only."
                    control={skipSelect('Skip credits', autoSkipCredits, setAutoSkipCredits)}
                  />
                </SettingsGroup>

                {watchTogetherEnabled && (
                  <SettingsGroup
                    title="Watch Together"
                    footer="Profiles in your own household can invite you unless you choose Nobody."
                  >
                    <SettingRow
                      title="Who can invite you"
                      description="Controls who can send you Watch Together room invites."
                      control={
                        <SelectWrap className="w-full sm:w-56">
                          <select
                            value={togetherPolicy ?? 'everyone'}
                            disabled={togetherPolicy === null || togetherPolicyBusy}
                            onChange={(e) => void handleTogetherPolicyChange(e.target.value as TogetherInvitePolicy)}
                            aria-label="Who can invite you to Watch Together"
                            className={selectClass}
                          >
                            <option value="everyone">Anyone on this server</option>
                            <option value="favourites">Only my favourites</option>
                            <option value="nobody">Nobody</option>
                          </select>
                        </SelectWrap>
                      }
                    >
                      {togetherPolicyError && (
                        <p className="text-xs text-danger">{togetherPolicyError}</p>
                      )}
                    </SettingRow>
                    {onOpenWatchTogether && (
                      <SettingRow
                        title="Rooms, favourites & groups"
                        description="Join a room by code, answer pending invites, and manage your saved favourites and groups."
                        control={
                          <button
                            type="button"
                            onClick={onOpenWatchTogether}
                            className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            <Users className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                            Open Watch Together
                          </button>
                        }
                      />
                    )}
                  </SettingsGroup>
                )}
              </>
            )}

            {section === 'languages' && (
              <>
                <SettingsGroup
                  title="Anime"
                  footer="Anime libraries only. Your defaults below still apply to movies, TV and everything else."
                >
                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <PresetCard
                      active={animeAudio === 'subbed'}
                      title="Subbed"
                      detail="Japanese audio · Full subtitles"
                      onClick={() => setAnimeAudio('subbed')}
                    />
                    <PresetCard
                      active={animeAudio === 'dubbed'}
                      title="Dubbed"
                      detail="Your language · Signs & Songs only"
                      onClick={() => setAnimeAudio('dubbed')}
                    />
                  </div>
                </SettingsGroup>

                <SettingsGroup title="Defaults">
                  <SettingRow
                    title="Audio language"
                    description={
                      audioLang
                        ? "Plays this language when the file has it, otherwise the file's default track."
                        : 'Plays whichever track the file marks as default, usually the original language.'
                    }
                    control={
                      <SelectWrap className="w-full sm:w-64">
                        <select
                          value={audioLang}
                          onChange={(e) => setAudioLang(e.target.value)}
                          aria-label="Preferred audio language"
                          className={selectClass}
                        >
                          {LANGUAGES.map((l) => (
                            <option key={l.code || 'auto'} value={l.code}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </SelectWrap>
                    }
                  />
                  <SettingRow
                    title="Subtitle language"
                    control={
                      <SelectWrap className="w-full sm:w-64">
                        <select
                          value={subLang}
                          onChange={(e) => setSubLang(e.target.value)}
                          aria-label="Preferred subtitle language"
                          className={selectClass}
                        >
                          {LANGUAGES.filter((l) => l.code !== '').map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </SelectWrap>
                    }
                  />
                  <ToggleRow
                    title="Always show subtitles"
                    description="When off, subtitles still turn on when the audio isn't in your subtitle language. Anime follows the choice above."
                    checked={subsEnabled}
                    onChange={setSubsEnabled}
                  />
                </SettingsGroup>

                <SettingsGroup
                  title="Subtitle appearance"
                  footer="Synced to your account, so every Lune app uses the same style."
                >
                  <div className="p-4">
                    <SubtitleStyleControls
                      value={subStyle}
                      onChange={(next) => {
                        subStyleTouchedRef.current = true;
                        setSubStyle(next);
                      }}
                      showPreview
                    />
                  </div>
                </SettingsGroup>
              </>
            )}

            {section === 'appearance' && (
              <>
                <SettingsGroup title="Theme">
                  <SettingRow
                    title="Appearance"
                    description="Match your device setting, or always use Light or Dark."
                    control={<ThemeSwitcher variant="labeled" />}
                  />
                </SettingsGroup>

                <SettingsGroup title="Home">
                  <ToggleRow
                    title="Combine Next Up into Continue Watching"
                    description="Merge upcoming episodes into the Continue Watching shelf, sorted by recent activity."
                    checked={combineNextUp}
                    onChange={setCombineNextUp}
                  />
                  <ToggleRow
                    title="In-app notifications"
                    description="Show the Notifications bell in the navigation bar for Watch Together invites, request updates, and alerts."
                    checked={notificationsEnabled}
                    onChange={setNotificationsEnabled}
                  />
                </SettingsGroup>

                <SettingsGroup title="Ratings">
                  <SettingRow
                    stacked
                    title="Rating sources"
                    description="Choose which ratings appear on the Home banner and media pages."
                    control={
                      ratingSources.some((r) => availableRatingSources.includes(r)) ? (
                        <button
                          type="button"
                          onClick={() => setRatingSources([])}
                          className="inline-flex items-center min-h-11 px-2.5 -mr-2.5 rounded-full text-xs font-medium text-ink-secondary hover:text-ink underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Hide all
                        </button>
                      ) : undefined
                    }
                  >
                    <div className="flex flex-wrap gap-2">
                      {RATING_SOURCE_OPTIONS.filter((opt) => availableRatingSources.includes(opt.id)).map((opt) => {
                        const active = ratingSources.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setRatingSources((prev) =>
                                prev.includes(opt.id) ? prev.filter((r) => r !== opt.id) : [...prev, opt.id],
                              )
                            }
                            className={`inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-full border text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                              active
                                ? 'bg-tone/12 border-tone/35 text-ink font-semibold'
                                : 'bg-surface border-tone/10 text-ink-secondary hover:text-ink'
                            }`}
                          >
                            {active && <Check className="w-3.5 h-3.5 text-ink shrink-0" aria-hidden="true" />}
                            <span>{opt.label}</span>
                            <span className="text-xs text-ink-secondary tabular-nums">{opt.example}</span>
                          </button>
                        );
                      })}
                    </div>
                    {(() => {
                      // Explain the TMDB fallback only when there is one: some source is in use and
                      // TMDB isn't among them. Name the source filters and Top Rated use.
                      const active = activeRatingSources(ratingSources, availableRatingSources);
                      if (active.length === 0 || active.includes('tmdb')) return null;
                      const primary = RATING_SOURCE_OPTIONS.find((o) => o.id === active[0])?.label ?? active[0];
                      return (
                        <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
                          New titles often have no score from your sources yet. Their TMDB score is shown
                          instead once enough people have rated it (50 votes, or 10 for an episode), and
                          your source takes over as soon as it has one. Filters and Top Rated use{' '}
                          {primary} only.
                        </p>
                      );
                    })()}
                  </SettingRow>
                </SettingsGroup>

                <SettingsGroup title="Posters">
                  <SettingRow
                    stacked
                    title="Poster badges"
                    description="Choose which metadata pills appear over poster artwork. Default is none."
                    control={
                      posterBadges.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => setPosterBadges([])}
                          className="inline-flex items-center min-h-11 px-2.5 -mr-2.5 rounded-full text-xs font-medium text-ink-secondary hover:text-ink underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Clear all
                        </button>
                      ) : undefined
                    }
                  >
                    <div className="flex flex-wrap gap-2">
                      {POSTER_BADGE_OPTIONS.map((opt) => {
                        const active = posterBadges.includes(opt.id);
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setPosterBadges((prev) =>
                                prev.includes(opt.id) ? prev.filter((b) => b !== opt.id) : [...prev, opt.id],
                              )
                            }
                            className={`inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-full border text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 ${
                              active
                                ? 'bg-tone/12 border-tone/35 text-ink font-semibold'
                                : 'bg-surface border-tone/10 text-ink-secondary hover:text-ink'
                            }`}
                          >
                            {active && <Check className="w-3.5 h-3.5 text-ink shrink-0" aria-hidden="true" />}
                            <span>{opt.label}</span>
                            <span className="text-xs text-ink-secondary tabular-nums">{opt.example}</span>
                          </button>
                        );
                      })}
                    </div>
                  </SettingRow>
                </SettingsGroup>
              </>
            )}

            {section === 'account' && (
              <>
                <SettingsGroup title="Profile">
                  <SettingRow
                    title="Display name"
                    description="Shown in the header and to admins in the console."
                    control={
                      <input
                        type="text"
                        value={name}
                        maxLength={64}
                        onChange={(e) => setName(e.target.value)}
                        aria-label="Display name"
                        className={`${inputClass} w-full sm:w-64`}
                      />
                    }
                  />
                  <SettingRow
                    stacked
                    title="Profile Icon & Photo"
                    description="Pick a preset icon or upload a custom photo. Changes apply right away."
                  >
                    <ProfileIconPicker
                      displayName={name.trim() || displayName}
                      username={username}
                      value={avatarIcon}
                      onChange={handleSelectAvatarIcon}
                      avatarUrl={avatarUrl}
                      onUploadPhoto={handleUploadAvatar}
                      onRemovePhoto={handleRemoveAvatar}
                      photoBusy={avatarBusy}
                      error={avatarError}
                    />
                  </SettingRow>
                </SettingsGroup>

                {!isManaged && !isKids && onOpenProfiles && (
                  <SettingsGroup title="Household">
                    <SettingRow
                      title={
                        <span className="flex items-center gap-2">
                          <Users className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                          Household Profiles
                        </span>
                      }
                      description="Add Kids or family profiles under your account with separate watch history, rating limits, and optional PINs."
                      control={
                        <button
                          type="button"
                          onClick={onOpenProfiles}
                          className="h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                        >
                          Manage Profiles…
                        </button>
                      }
                    />
                  </SettingsGroup>
                )}

                <SettingsGroup title="Security">
                  <SettingRow
                    title={
                      <span className="flex items-center gap-2">
                        <KeyRound className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                        Profile PIN
                      </span>
                    }
                    description={
                      isKids
                        ? 'Kids profiles cannot set a profile PIN.'
                        : hasPin
                          ? !isManaged
                            ? 'Required when switching back into your profile from a Kids or managed profile.'
                            : 'Required when switching into this profile from the household switcher.'
                          : !isManaged
                            ? 'Add a 4–8 digit PIN to protect switching back into your profile from a Kids or managed profile.'
                            : 'Add a 4–8 digit PIN to protect this profile on shared devices.'
                    }
                    control={
                      !isKids && pinMode === 'idle' ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setPinMode('set');
                              setPinNew('');
                              resetPinProof();
                              setPinError('');
                              setPinNotice('');
                            }}
                            className="h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            {hasPin ? 'Change PIN' : 'Set PIN'}
                          </button>
                          {hasPin && (
                            <button
                              type="button"
                              onClick={() => {
                                setPinMode('clear');
                                setPinNew('');
                                resetPinProof();
                                setPinError('');
                                setPinNotice('');
                              }}
                              className="h-11 px-4 rounded-full bg-danger/10 hover:bg-danger/20 border border-danger/30 text-sm font-semibold text-danger transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              Clear PIN
                            </button>
                          )}
                        </div>
                      ) : undefined
                    }
                  >
                    {pinMode === 'set' && (
                      <div className="rounded-xl bg-surface border border-tone/10 p-4 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {hasPin && pinProofInput('')}
                          <input
                            type="password"
                            inputMode="numeric"
                            value={pinNew}
                            onChange={(e) => setPinNew(e.target.value.replace(/\D/g, '').slice(0, 8))}
                            onKeyDown={noSubmitOnEnter}
                            placeholder="New PIN (4–8 digits)"
                            autoComplete="off"
                            className={`${inputClass} tabular-nums`}
                          />
                        </div>
                        {pinProofToggle}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setPinMode('idle');
                              setPinError('');
                              resetPinProof();
                            }}
                            className="h-11 px-4 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={pinBusy || pinNew.trim().length < 4 || !pinProofReady}
                            onClick={handleSavePIN}
                            className="h-11 px-4 rounded-full bg-tone/[0.12] hover:bg-tone/[0.18] disabled:opacity-50 text-ink font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            {pinBusy ? 'Saving…' : 'Save PIN'}
                          </button>
                        </div>
                      </div>
                    )}

                    {pinMode === 'clear' && (
                      <div className="rounded-xl bg-surface border border-danger/25 p-4 space-y-3">
                        <div className="text-xs text-ink-secondary">
                          Confirm your current PIN to remove PIN protection from this profile.
                        </div>
                        {pinProofInput('w-full sm:w-64')}
                        {pinProofToggle}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setPinMode('idle');
                              setPinError('');
                              resetPinProof();
                            }}
                            className="h-11 px-4 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={pinBusy || !pinProofReady}
                            onClick={handleClearPIN}
                            className="h-11 px-4 rounded-full bg-danger text-on-danger font-semibold text-sm disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                          >
                            {pinBusy ? 'Clearing…' : 'Confirm Clear PIN'}
                          </button>
                        </div>
                      </div>
                    )}

                    {pinNotice && (
                      <div className="rounded-lg bg-healthy/10 border border-healthy/30 px-3 py-2 text-xs text-healthy">
                        {pinNotice}
                      </div>
                    )}

                    {pinError && (
                      <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                        {pinError}
                      </div>
                    )}
                  </SettingRow>

                  {!isManaged && (
                    <div ref={totpSectionRef}>
                      <SettingRow
                      title={
                        <span className="flex items-center gap-2">
                          <ShieldCheck
                            className={`w-4 h-4 ${totpEnabled ? 'text-healthy' : 'text-ink-secondary'}`}
                            aria-hidden="true"
                          />
                          Two-factor authentication
                        </span>
                      }
                      description={
                        totpEnabled
                          ? 'Protected with an authenticator app (TOTP).'
                          : 'Require a 6-digit authenticator code when signing in.'
                      }
                      control={
                        <>
                          {!totpEnabled && !totpSetup && (
                            <button
                              type="button"
                              disabled={totpBusy}
                              onClick={handleStartTOTP}
                              className="h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              Enable 2FA
                            </button>
                          )}
                          {totpEnabled && !totpDisabling && !totpRequired && (
                            <button
                              type="button"
                              onClick={() => {
                                setTotpDisabling(true);
                                setTotpError('');
                                setTotpPassword('');
                                setTotpCode('');
                              }}
                              className="h-11 px-4 rounded-full bg-danger/10 hover:bg-danger/20 border border-danger/30 text-sm font-semibold text-danger transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              Disable 2FA
                            </button>
                          )}
                          {totpEnabled && totpRequired && (
                            <span className="px-2.5 py-1 rounded-full bg-healthy/15 text-xs font-medium text-healthy">
                              Required by admin
                            </span>
                          )}
                        </>
                      }
                    >
                      {totpSetup && (
                        <div className="rounded-xl bg-surface border border-tone/10 p-4 space-y-4">
                          <div className="text-xs text-ink-secondary leading-relaxed">
                            Scan this QR code with your authenticator app (1Password, Apple Passwords, Bitwarden,
                            Google Authenticator), then confirm with your password and a 6-digit code.
                          </div>

                          <div className="flex flex-col sm:flex-row sm:items-start gap-4">
                            {qrMatrix && (
                              <div className="flex flex-col items-center gap-2 shrink-0">
                                <div className="rounded-xl bg-white p-2.5 shadow-sm border border-tone/10">
                                  <svg
                                    viewBox={`0 0 ${qrMatrix.size} ${qrMatrix.size}`}
                                    className="w-40 h-40 block"
                                    shapeRendering="crispEdges"
                                    role="img"
                                    aria-label="Two-factor authentication QR code"
                                  >
                                    <rect width={qrMatrix.size} height={qrMatrix.size} fill="#FFFFFF" />
                                    {qrMatrix.data.map((row, y) =>
                                      row.map((cell, x) =>
                                        cell ? (
                                          <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#09090B" />
                                        ) : null,
                                      ),
                                    )}
                                  </svg>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setShowManualKey((v) => !v)}
                                  className="inline-flex items-center min-h-11 px-3 rounded-full text-xs text-ink-secondary hover:text-ink underline underline-offset-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  {showManualKey ? 'Hide setup key' : "Can't scan? Show setup key"}
                                </button>
                              </div>
                            )}

                            <div className="flex-1 min-w-0 space-y-2.5">
                              {showManualKey && (
                                <div className="flex items-center gap-2">
                                  <code className="flex-1 rounded-lg bg-canvas border border-tone/12 px-3 py-2 text-xs font-mono text-ink break-all select-all">
                                    {totpSetup.secret}
                                  </code>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!(await copyText(totpSetup.secret))) return;
                                      setCopiedSecret(true);
                                      setTimeout(() => setCopiedSecret(false), 1800);
                                    }}
                                    aria-label="Copy setup secret"
                                    className="w-11 h-11 shrink-0 rounded-full grid place-items-center bg-tone/[0.08] hover:bg-tone/[0.14] text-ink-secondary hover:text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                    title="Copy secret"
                                  >
                                    {copiedSecret ? (
                                      <Check className="w-4 h-4 text-healthy" aria-hidden="true" />
                                    ) : (
                                      <Copy className="w-4 h-4" aria-hidden="true" />
                                    )}
                                  </button>
                                </div>
                              )}
                              <input
                                type="password"
                                value={totpPassword}
                                onChange={(e) => setTotpPassword(e.target.value)}
                                onKeyDown={noSubmitOnEnter}
                                placeholder="Current password"
                                autoComplete="current-password"
                                className={`${inputClass} w-full`}
                              />
                              <input
                                type="text"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                value={totpCode}
                                onChange={(e) => setTotpCode(e.target.value)}
                                onKeyDown={noSubmitOnEnter}
                                placeholder="6-digit code"
                                className={`${inputClass} w-full font-mono tabular-nums`}
                              />
                              <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTotpSetup(null);
                                    setTotpError('');
                                  }}
                                  className="h-11 px-4 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={totpBusy || !totpPassword || totpCode.trim().length < 6}
                                  onClick={handleEnableTOTP}
                                  className="h-11 px-4 rounded-full bg-tone/[0.12] hover:bg-tone/[0.18] disabled:opacity-50 text-ink font-semibold text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                                >
                                  {totpBusy ? 'Verifying…' : 'Verify & Enable'}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {totpDisabling && (
                        <div className="rounded-xl bg-surface border border-danger/25 p-4 space-y-3">
                          <div className="text-xs text-ink-secondary">
                            Confirm your password and a current authenticator (or recovery) code to disable 2FA.
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <input
                              type="password"
                              value={totpPassword}
                              onChange={(e) => setTotpPassword(e.target.value)}
                              onKeyDown={noSubmitOnEnter}
                              placeholder="Current password"
                              autoComplete="current-password"
                              className={inputClass}
                            />
                            <input
                              type="text"
                              value={totpCode}
                              onChange={(e) => setTotpCode(e.target.value)}
                              onKeyDown={noSubmitOnEnter}
                              placeholder="Code or XXXX-XXXX"
                              autoComplete="one-time-code"
                              className={`${inputClass} font-mono`}
                            />
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setTotpDisabling(false);
                                setTotpError('');
                              }}
                              className="h-11 px-4 rounded-full text-sm font-medium text-ink-secondary hover:text-ink hover:bg-tone/[0.06] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              disabled={totpBusy || !totpPassword || !totpCode.trim()}
                              onClick={handleDisableTOTP}
                              className="h-11 px-4 rounded-full bg-danger text-on-danger font-semibold text-sm disabled:opacity-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                            >
                              {totpBusy ? 'Disabling…' : 'Confirm Disable'}
                            </button>
                          </div>
                        </div>
                      )}

                      {recoveryCodes && recoveryCodes.length > 0 && (
                        <div className="rounded-xl bg-healthy/10 border border-healthy/30 p-4 space-y-2.5">
                          <div className="text-sm font-semibold text-healthy">
                            2FA enabled. Save your one-time recovery codes
                          </div>
                          <p className="text-xs text-ink-secondary">
                            Store these codes somewhere safe. Each code can be used once if you lose your
                            authenticator device.
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-sm text-ink">
                            {recoveryCodes.map((c) => (
                              <div
                                key={c}
                                className="rounded-lg bg-surface border border-tone/12 px-2 py-1.5 text-center select-all"
                              >
                                {c}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {totpError && (
                        <div className="rounded-lg bg-danger/10 border border-danger/30 px-3 py-2 text-sm text-danger">
                          {totpError}
                        </div>
                      )}
                    </SettingRow>
                    </div>
                  )}
                </SettingsGroup>

                <SettingsGroup title="Watch History">
                  <SettingRow
                    title={
                      <span className="flex items-center gap-2">
                        <ArrowLeftRight className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
                        Import and export watch state
                      </span>
                    }
                    description="Bring watched progress, favorites, and watchlist from Plex, Jellyfin, Emby, or a JSON backup."
                    control={
                      <button
                        type="button"
                        onClick={() => setShowImporter(true)}
                        className="h-11 px-4 rounded-full bg-tone/[0.08] hover:bg-tone/[0.14] text-sm font-semibold text-ink transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      >
                        Import / Export…
                      </button>
                    }
                  />
                </SettingsGroup>
              </>
            )}

            {section === 'about' && (
              <>
                <SettingsGroup>
                  <div className="px-4 py-5 flex items-center gap-4">
                    <div className="shrink-0">
                      <LuneMark alt="Lune" className="w-12 h-12" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-ink">Lune</div>
                      <div className="text-xs text-ink-secondary mt-0.5">
                        {tagline || 'Your universe. Your media.'}
                      </div>
                    </div>
                  </div>
                  {serverVersion && (
                    <SettingRow
                      title="Server Version"
                      control={<span className="text-sm text-ink-secondary tabular-nums">{serverVersion}</span>}
                    />
                  )}
                  <SettingRow
                    title="Source & Licence"
                    description="Free and open-source software under AGPL-3.0."
                    control={
                      <a
                        href="https://github.com/LuneServer"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-ink-secondary hover:text-ink transition-colors"
                      >
                        GitHub
                      </a>
                    }
                  />
                </SettingsGroup>

                <SettingsGroup title="Data & Credits">
                  <div className="px-4 py-4 space-y-3">
                    <a
                      href="https://www.themoviedb.org/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block"
                      aria-label="The Movie Database (TMDB)"
                    >
                      <img src="/tmdb-logo.svg" alt="TMDB" className="h-3.5 w-auto" />
                    </a>
                    <p className="text-xs text-ink-secondary leading-relaxed">
                      This product uses the TMDB API but is not endorsed or certified by TMDB.
                    </p>
                  </div>
                  <div className="px-4 py-3.5 space-y-1.5">
                    <div className="text-xs font-semibold text-ink">IMDb</div>
                    <p className="text-xs text-ink-secondary leading-relaxed">
                      Information courtesy of IMDb (
                      <a
                        href="https://www.imdb.com"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2 hover:text-ink"
                      >
                        https://www.imdb.com
                      </a>
                      ). Used with permission.
                    </p>
                  </div>
                </SettingsGroup>
              </>
            )}
          </div>

          <footer className="shrink-0 flex items-center justify-end gap-3 px-4 pt-3 sm:px-8 sm:py-4 border-t border-tone/[0.08] bg-canvas/40 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {error && <div className="mr-auto min-w-0 text-sm text-danger truncate">{error}</div>}
            <button
              type="button"
              onClick={onClose}
              className="h-11 px-5 rounded-full text-sm font-semibold text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-11 px-6 rounded-full bg-accent hover:bg-accent-hover disabled:opacity-60 text-on-accent font-semibold text-[15px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </footer>
        </div>
      </form>

      {showImporter && (
        <WatchStateImportModal
          onClose={() => setShowImporter(false)}
          onImported={onWatchStateImported}
        />
      )}
    </div>
  );
}
