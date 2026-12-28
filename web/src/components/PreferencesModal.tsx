import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  ArrowLeft,
  Check,
  Info,
  Languages,
  Loader2,
  Palette,
  PlayCircle,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  api,
  type AutoSkipMode,
  type PosterBadge,
  type RatingSource,
  type TogetherInvitePolicy,
  type User,
  type UserPreferences,
} from '../lib/api';
import { AutoSaver, type AutoSaverState } from '../lib/autoSaver';
import { formatServerError } from '../lib/errorMessage';
import { loadOwnProfile, saveOwnPreferences } from '../lib/ownProfile';
import { verifySessionOnResume } from '../lib/sessionAuth';
import { POSTER_BADGE_OPTIONS } from '../lib/posterBadges';
import {
  activeRatingSources,
  DEFAULT_RATING_SOURCES,
  RATING_SOURCE_OPTIONS,
  useAvailableRatingSources,
} from '../lib/ratingSources';
import { AUTO_SKIP_DEFAULTS, SKIP_COUNTDOWN_SECONDS, normalizeAutoSkip } from '../lib/skipSegments';
import { resolveSubtitleStyle } from '../lib/subtitleStyle';
import { useTheme } from '../lib/theme';
import { useDialogFocus } from '../lib/useDialogFocus';
import { useWarnBeforeUnload } from '../lib/useWarnBeforeUnload';
import { FormError } from './FormField';
import { LuneMark } from './LuneMark';
import { ProfileAvatar } from './ProfileAvatar';
import { SubtitleStyleControls } from './SubtitleStyleControls';
import { ThemeSwitcher } from './ThemeSwitcher';
import { WatchStateImportModal } from './WatchStateImportModal';
import {
  FORM_TITLES,
  NameForm,
  PasswordForm,
  PictureForm,
  PinForm,
  TwoStepOffForm,
  TwoStepOnForm,
  type AccountForm,
} from './settings/AccountForms';
import {
  ChipsRow,
  PresetCard,
  ROW_BUTTON,
  SelectRow,
  SettingRow,
  SettingsGroup,
  ToggleRow,
} from './settings/SettingsParts';
import { RECOVERY_TITLE } from './TwoStep';

interface Props {
  user: User;
  serverVersion?: string;
  tagline?: string;
  onClose: () => void;
  /** Something about this person was saved. */
  onUserChanged: (changes: Partial<User>) => void;
  onWatchStateImported?: () => void;
  onOpenProfiles?: () => void;
  watchTogetherEnabled?: boolean;
  onOpenWatchTogether?: () => void;
}

const LANGUAGES = [
  { value: 'ja', label: 'Japanese (日本語)' },
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'ko', label: 'Korean' },
  { value: 'zh', label: 'Chinese' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'it', label: 'Italian' },
];

/** The list, plus a language set elsewhere that isn't in it, so the picker never shows the wrong one. */
function languageOptions(current: string) {
  return !current || LANGUAGES.some((l) => l.value === current)
    ? LANGUAGES
    : [...LANGUAGES, { value: current, label: current }];
}

const SKIP_OPTIONS: { value: AutoSkipMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'countdown', label: `After ${SKIP_COUNTDOWN_SECONDS} seconds` },
  { value: 'instant', label: 'Straight away' },
];

type SectionId = 'playback' | 'languages' | 'appearance' | 'account' | 'about';

const SECTIONS: { id: SectionId; label: string; icon: LucideIcon }[] = [
  { id: 'playback', label: 'Playback', icon: PlayCircle },
  { id: 'languages', label: 'Audio and subtitles', icon: Languages },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'account', label: 'Account', icon: UserRound },
  { id: 'about', label: 'About', icon: Info },
];

/** Settings that aren't under Playback, to show where one couldn't be saved. */
const SECTION_SETTINGS: Partial<Record<SectionId, string[]>> = {
  languages: ['anime_audio', 'audio_language', 'subtitle_language', 'subtitles_enabled', 'subtitle_style'],
  appearance: ['combine_next_up', 'notifications_enabled', 'rating_sources', 'poster_badges'],
};

function sectionOf(setting: string): SectionId {
  return SECTIONS.find((s) => SECTION_SETTINGS[s.id]?.includes(setting))?.id ?? 'playback';
}

const DEFAULT_PREFERENCES: UserPreferences = { subtitles_enabled: false, autoplay_next: true };
const SAVE_FAILED = 'Couldn’t save this, so it’s back to how it was. Try again.';
const ROUND_BUTTON =
  'w-11 h-11 shrink-0 rounded-full grid place-items-center text-ink-secondary hover:text-ink hover:bg-tone/[0.08] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55';

function useSaver<T extends object>(create: () => AutoSaver<T>): [AutoSaver<T>, AutoSaverState<T>] {
  const [saver] = useState(create);
  return [saver, useSyncExternalStore(saver.subscribe, saver.getState)];
}

/** Turns one entry of a list on or off, or (null) all of them off. */
function toggled<V>(list: V[], entry: V | null): V[] {
  if (entry === null) return [];
  return list.includes(entry) ? list.filter((v) => v !== entry) : [...list, entry];
}

/**
 * Settings. Every switch and choice saves as soon as it changes (`AutoSaver`); one that can't be
 * saved goes back and says why beside it. Names, passwords and PINs open a small form in the same
 * window with a button of its own.
 */
export function PreferencesModal({
  user,
  serverVersion,
  tagline,
  onClose,
  onUserChanged,
  onWatchStateImported,
  onOpenProfiles,
  watchTogetherEnabled = false,
  onOpenWatchTogether,
}: Props) {
  // The person this window was opened for. Saves refuse to touch anyone else.
  const [userId] = useState(user.id);
  const panelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const [section, setSection] = useState<SectionId>('playback');
  const [form, setForm] = useState<AccountForm | null>(null);
  const [showingCodes, setShowingCodes] = useState(false);
  const [showImporter, setShowImporter] = useState(false);
  const availableRatingSources = useAvailableRatingSources();

  const onUserChangedRef = useRef(onUserChanged);
  onUserChangedRef.current = onUserChanged;
  const userRef = useRef(user);
  userRef.current = user;

  const [prefsSaver, prefs] = useSaver<UserPreferences>(
    () =>
      new AutoSaver(
        user.preferences ?? DEFAULT_PREFERENCES,
        async (changes) => {
          const preferences = await saveOwnPreferences(userId, changes);
          onUserChangedRef.current({ preferences });
          return preferences;
        },
        (err) => formatServerError(err, SAVE_FAILED),
      ),
  );
  const [policySaver, policy] = useSaver<{ policy: TogetherInvitePolicy | null }>(
    () =>
      new AutoSaver<{ policy: TogetherInvitePolicy | null }>(
        { policy: null },
        async (changes) => {
          await loadOwnProfile(userId);
          if (changes.policy) await api.setTogetherInvitePolicy(changes.policy, userId);
          return { policy: changes.policy ?? null };
        },
        (err) => formatServerError(err, SAVE_FAILED),
      ),
  );
  const [policyLoadFailed, setPolicyLoadFailed] = useState(false);

  // "Saved" for two seconds after each save, or "Saving…" when one is slow.
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef(0);
  const announce = useCallback((message: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2000);
  }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const saves = prefs.saves + policy.saves;
  useEffect(() => {
    if (saves > 0) announce('Saved');
  }, [saves, announce]);

  useEffect(() => {
    if (Object.keys({ ...prefs.errors, ...policy.errors }).length > 0) setNotice('');
  }, [prefs.errors, policy.errors]);

  // The theme is kept in this browser rather than on the server, but it is saved all the same.
  const { theme } = useTheme();
  const shownTheme = useRef(theme);
  useEffect(() => {
    if (shownTheme.current === theme) return;
    shownTheme.current = theme;
    announce('Saved');
  }, [theme, announce]);

  const saving = prefs.saving || policy.saving;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const timer = window.setTimeout(() => setSlow(true), 600);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [saving]);

  // Closing, or going on to something else, waits for a save that is still going, so a failure is
  // seen. A second press goes at once.
  const closing = useRef(false);
  const leaveFor = useCallback(
    async (next: () => void) => {
      if (closing.current || !(prefsSaver.getState().saving || policySaver.getState().saving)) {
        closing.current = false;
        next();
        return;
      }
      closing.current = true;
      const results = await Promise.all([prefsSaver.settled(), policySaver.settled()]);
      if (!closing.current) return;
      closing.current = false;
      if (results.every(Boolean)) {
        next();
        return;
      }
      // The reason is beside the setting, which may be in another section by now.
      const failed = Object.keys({ ...prefsSaver.getState().errors, ...policySaver.getState().errors }).pop();
      if (failed) {
        setForm(null);
        setSection(sectionOf(failed));
      }
    },
    [prefsSaver, policySaver],
  );
  const requestClose = useCallback(() => leaveFor(onClose), [leaveFor, onClose]);
  useWarnBeforeUnload(saving);
  useEffect(
    () => () => {
      closing.current = false;
    },
    [],
  );

  // Start from what is stored now, and look again when coming back from another tab.
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      const mark = prefsSaver.mark();
      loadOwnProfile(userId)
        .then((profile) => {
          if (cancelled) return;
          const current = prefsSaver.refresh(profile.preferences, mark);
          const changes: Partial<User> = {
            display_name: profile.display_name,
            avatar_icon: profile.avatar_icon,
            has_pin: profile.has_pin,
            is_kids: profile.is_kids,
            is_managed: profile.is_managed,
            totp_enabled: profile.totp_enabled,
            totp_required: profile.totp_required,
            preferences: current ? profile.preferences : userRef.current.preferences,
          };
          const differs = (Object.keys(changes) as (keyof User)[]).some(
            (key) => JSON.stringify(changes[key]) !== JSON.stringify(userRef.current[key]),
          );
          if (differs) onUserChangedRef.current(changes);
        })
        .catch(() => {}); // Each save checks again and says what is wrong.
    };
    refresh();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void verifySessionOnResume(() => api.getMe()).then((status) => {
        if (!cancelled && document.visibilityState === 'visible' && status === 'ok') {
          refresh();
        }
      });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, prefsSaver]);

  useEffect(() => {
    if (!watchTogetherEnabled) return;
    let cancelled = false;
    const mark = policySaver.mark();
    api
      .getTogetherPeople()
      .then((res) => {
        if (!cancelled) policySaver.refresh({ policy: res.invite_policy }, mark);
      })
      .catch(() => {
        if (!cancelled) setPolicyLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [watchTogetherEnabled, policySaver]);

  // Going back from a form returns to the button that opened it.
  const returnTo = useRef<AccountForm | null>(null);
  const closeForm = useCallback(() => {
    setForm((open) => {
      returnTo.current = open;
      return null;
    });
    setShowingCodes(false);
  }, []);
  useEffect(() => {
    if (form) {
      if (!contentRef.current?.contains(document.activeElement)) backRef.current?.focus({ preventScroll: true });
      contentRef.current?.scrollTo({ top: 0 });
    } else if (returnTo.current) {
      const opener =
        contentRef.current?.querySelector<HTMLElement>(`[data-form="${returnTo.current}"]`) ??
        contentRef.current?.querySelector<HTMLElement>(`[data-form^="${returnTo.current.split('-')[0]}"]`);
      (opener ?? panelRef.current)?.focus();
      returnTo.current = null;
    }
  }, [form]);

  useDialogFocus(panelRef, {
    onClose: () => {
      if (showingCodes) return;
      if (form) closeForm();
      else void requestClose();
    },
    closeOnEscape: !showImporter,
  });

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
  }, [section, form]);

  function openSection(id: SectionId) {
    if (showingCodes) return;
    returnTo.current = null;
    setForm(null);
    setSection(id);
  }

  function handleTabKeyDown(idx: number, e: ReactKeyboardEvent<HTMLButtonElement>) {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % SECTIONS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + SECTIONS.length) % SECTIONS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = SECTIONS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    openSection(SECTIONS[nextIdx].id);
    navRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIdx]?.focus();
  }

  const values = prefs.values;
  const set = (changes: Partial<UserPreferences>) => prefsSaver.set(changes);
  const activeSection = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const ratingSources = values.rating_sources ?? DEFAULT_RATING_SOURCES;
  const audioLang = values.audio_language ?? '';
  const subLang = values.subtitle_language || 'en';
  const animeAudio = values.anime_audio ?? 'subbed';
  const ownsAccount = !user.is_managed && !user.is_kids;

  // Explain the TMDB fallback only when there is one: some source is in use and TMDB isn't among
  // them. Name the source that filters and Top Rated use.
  const activeSources = activeRatingSources(ratingSources, availableRatingSources);
  const primarySource =
    activeSources.length > 0 && !activeSources.includes('tmdb')
      ? (RATING_SOURCE_OPTIONS.find((o) => o.id === activeSources[0])?.label ?? activeSources[0])
      : '';

  const formButton = (id: AccountForm, label: string, name: string) => (
    <button type="button" data-form={id} onClick={() => setForm(id)} aria-label={name} className={ROW_BUTTON}>
      {label}
    </button>
  );

  const formProps = {
    user,
    onDone: (changes: Partial<User>, message: string) => {
      if (Object.keys(changes).length > 0) onUserChanged(changes);
      closeForm();
      announce(message);
    },
  };

  const closeButton = (
    <button type="button" onClick={() => void requestClose()} aria-label="Close" className={`${ROUND_BUTTON} -mr-2.5`}>
      <X className="w-5 h-5" aria-hidden="true" />
    </button>
  );

  const pill = slow ? 'Saving…' : notice;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-md flex items-center justify-center sm:p-6 overscroll-contain"
      onClick={() => {
        // A stray click mustn't throw away what is being typed in a form.
        if (!form) void requestClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={form ? 'prefs-form-title' : 'prefs-title'}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full h-dvh sm:h-[min(780px,88dvh)] sm:max-w-[900px] flex flex-col sm:flex-row overflow-hidden sm:rounded-[24px] bg-surface sm:border border-tone/12 shadow-[0_28px_60px_-18px_rgba(0,0,0,0.55)] focus:outline-none"
      >
        {/* Sections: a rail on wider screens, a strip of tabs on a phone. */}
        <aside
          className={`shrink-0 sm:w-60 sm:border-r border-tone/[0.08] flex-col ${form ? 'hidden sm:flex' : 'flex'}`}
        >
          <div className="flex items-center justify-between px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-2 sm:px-6 sm:pt-[26px] sm:pb-4">
            <h2 id="prefs-title" className="text-2xl sm:text-xl font-semibold tracking-[-0.02em] text-ink">
              Settings
            </h2>
            <div className="sm:hidden">{closeButton}</div>
          </div>
          <nav
            ref={navRef}
            role="tablist"
            aria-label="Settings sections"
            className="lune-chip-row sm:[mask-image:none]! sm:[-webkit-mask-image:none]! flex sm:flex-col gap-2 sm:gap-0.5 overflow-x-auto overscroll-contain no-scrollbar pl-4 pr-10 sm:px-3 py-1 sm:py-0"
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
                  aria-disabled={showingCodes || undefined}
                  tabIndex={active ? 0 : -1}
                  onClick={() => openSection(s.id)}
                  onKeyDown={(e) => handleTabKeyDown(idx, e)}
                  className={`flex items-center gap-3 px-4 sm:px-3 min-h-11 rounded-full sm:rounded-xl text-sm whitespace-nowrap shrink-0 transition-colors cursor-pointer aria-disabled:opacity-50 aria-disabled:cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tone/55 ${
                    active
                      ? 'bg-ink text-canvas sm:bg-tone/12 sm:text-ink font-semibold'
                      : 'bg-tone/[0.08] sm:bg-transparent font-medium text-ink-secondary hover:text-ink sm:hover:bg-tone/[0.06]'
                  }`}
                >
                  <Icon className="hidden sm:block w-[18px] h-[18px] shrink-0" aria-hidden="true" />
                  {s.label}
                </button>
              );
            })}
          </nav>
        </aside>

        <div
          id="prefs-panel"
          role="tabpanel"
          aria-labelledby={`prefs-tab-${section}`}
          className="flex-1 min-w-0 min-h-0 flex flex-col"
        >
          {form ? (
            <header className="flex items-center gap-1 px-4 sm:px-8 pt-[max(1rem,env(safe-area-inset-top))] sm:pt-[18px] pb-1">
              {!showingCodes && (
                <button ref={backRef} type="button" onClick={closeForm} aria-label="Back" className={`${ROUND_BUTTON} -ml-2.5`}>
                  <ArrowLeft className="w-5 h-5" aria-hidden="true" />
                </button>
              )}
              <h3 id="prefs-form-title" className="flex-1 min-w-0 text-xl font-semibold tracking-[-0.02em] leading-[44px] text-ink">
                {showingCodes ? RECOVERY_TITLE : FORM_TITLES[form]}
              </h3>
              {!showingCodes && <div className="hidden sm:block">{closeButton}</div>}
            </header>
          ) : (
            <header className="hidden sm:flex items-center justify-between gap-4 px-8 pt-[18px] pb-1">
              <h3 className="text-xl font-semibold tracking-[-0.02em] text-ink">{activeSection.label}</h3>
              {closeButton}
            </header>
          )}

          <div
            ref={contentRef}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-8 pt-4 pb-[max(5.5rem,calc(4.5rem+env(safe-area-inset-bottom)))]"
          >
            {form && (
              <div className={form === 'picture' ? '' : 'sm:max-w-[420px]'}>
                {form === 'name' && <NameForm {...formProps} />}
                {form === 'picture' && (
                  <PictureForm
                    user={user}
                    onSaved={(changes) => {
                      onUserChanged(changes);
                      announce('Saved');
                    }}
                  />
                )}
                {form === 'password' && <PasswordForm {...formProps} />}
                {form === 'two-step-on' && <TwoStepOnForm {...formProps} onShowingCodes={() => setShowingCodes(true)} />}
                {form === 'two-step-off' && <TwoStepOffForm {...formProps} />}
                {form === 'pin' && <PinForm {...formProps} />}
                {form === 'pin-off' && <PinForm {...formProps} remove />}
              </div>
            )}

            {!form && section === 'playback' && (
              <div className="space-y-7">
                <SettingsGroup title="While you watch">
                  <ToggleRow
                    title="Play the next episode"
                    description="When an episode ends, the next one starts after a short countdown."
                    checked={values.autoplay_next}
                    onChange={(v) => set({ autoplay_next: v })}
                    error={prefs.errors.autoplay_next}
                  />
                  <ToggleRow
                    title="Show chapters on the progress bar"
                    description="Skip buttons still appear when this is off."
                    checked={values.show_chapter_markers ?? true}
                    onChange={(v) => set({ show_chapter_markers: v })}
                    error={prefs.errors.show_chapter_markers}
                  />
                </SettingsGroup>

                <SettingsGroup
                  title="Skip automatically"
                  footer="When these are off, you still get a Skip button. The times come from the file’s chapters, or from TheIntroDB and IntroDB, where people share them. Film credits are never skipped automatically."
                >
                  <SelectRow
                    title="Intros"
                    label="Skip intros"
                    value={normalizeAutoSkip(values.auto_skip_intro, AUTO_SKIP_DEFAULTS.intro)}
                    options={SKIP_OPTIONS}
                    onChange={(v) => set({ auto_skip_intro: v })}
                    error={prefs.errors.auto_skip_intro}
                  />
                  <SelectRow
                    title="Recaps"
                    label="Skip recaps"
                    value={normalizeAutoSkip(values.auto_skip_recap, AUTO_SKIP_DEFAULTS.recap)}
                    options={SKIP_OPTIONS}
                    onChange={(v) => set({ auto_skip_recap: v })}
                    error={prefs.errors.auto_skip_recap}
                  />
                  <SelectRow
                    title="Credits"
                    label="Skip credits"
                    description="Episodes only"
                    value={normalizeAutoSkip(values.auto_skip_credits, AUTO_SKIP_DEFAULTS.credits)}
                    options={SKIP_OPTIONS}
                    onChange={(v) => set({ auto_skip_credits: v })}
                    error={prefs.errors.auto_skip_credits}
                  />
                </SettingsGroup>

                {watchTogetherEnabled && (
                  <SettingsGroup title="Watch Together">
                    <SelectRow
                      title="Who can invite you"
                      label="Who can invite you to Watch Together"
                      description="Profiles on your own account can invite you unless you choose Nobody."
                      value={policy.values.policy ?? 'everyone'}
                      disabled={policy.values.policy === null}
                      options={[
                        { value: 'everyone', label: 'Anyone on this server' },
                        { value: 'favourites', label: 'Only my favourites' },
                        { value: 'nobody', label: 'Nobody' },
                      ]}
                      onChange={(v) => policySaver.set({ policy: v })}
                      error={
                        policy.errors.policy ??
                        (policyLoadFailed ? 'Couldn’t load this. Close Settings and open it again.' : undefined)
                      }
                    />
                    {onOpenWatchTogether && (
                      <SettingRow
                        title="Rooms, favourites and groups"
                        description="Join a room, answer invitations and choose who you watch with"
                        control={
                          <button
                            type="button"
                            onClick={() => void leaveFor(onOpenWatchTogether)}
                            aria-label="Open Watch Together"
                            className={ROW_BUTTON}
                          >
                            Open
                          </button>
                        }
                      />
                    )}
                  </SettingsGroup>
                )}
              </div>
            )}

            {!form && section === 'languages' && (
              <div className="space-y-7">
                <SettingsGroup
                  title="Anime"
                  footer="For anime libraries only. The choices below are for everything else."
                >
                  <div className="py-3.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <PresetCard
                        active={animeAudio === 'subbed'}
                        title="Subbed"
                        detail="Japanese audio with full subtitles"
                        onClick={() => set({ anime_audio: 'subbed' })}
                      />
                      <PresetCard
                        active={animeAudio === 'dubbed'}
                        title="Dubbed"
                        detail="Your language, with subtitles for signs and songs"
                        onClick={() => set({ anime_audio: 'dubbed' })}
                      />
                    </div>
                    <FormError className="mt-2.5">{prefs.errors.anime_audio}</FormError>
                  </div>
                </SettingsGroup>

                <SettingsGroup title="Languages">
                  <SelectRow
                    title="Audio"
                    label="Audio language"
                    description={
                      audioLang
                        ? 'Used when the file has it. If not, you hear the file’s own first choice.'
                        : 'Whichever the file is set to, usually the original language.'
                    }
                    value={audioLang}
                    options={[{ value: '', label: 'The file’s own choice' }, ...languageOptions(audioLang)]}
                    onChange={(v) => set({ audio_language: v || undefined })}
                    error={prefs.errors.audio_language}
                  />
                  <SelectRow
                    title="Subtitles"
                    label="Subtitle language"
                    value={subLang}
                    options={languageOptions(subLang)}
                    onChange={(v) => set({ subtitle_language: v })}
                    error={prefs.errors.subtitle_language}
                  />
                  <ToggleRow
                    title="Always show subtitles"
                    description="When this is off, subtitles still appear if the audio isn’t in your subtitle language. Anime follows the choice above."
                    checked={Boolean(values.subtitles_enabled)}
                    onChange={(v) => set({ subtitles_enabled: v })}
                    error={prefs.errors.subtitles_enabled}
                  />
                </SettingsGroup>

                <SettingsGroup title="How subtitles look" footer="The same in every Lune app you sign in to.">
                  <div className="py-3.5">
                    <SubtitleStyleControls
                      value={resolveSubtitleStyle(values.subtitle_style)}
                      onChange={(next) => set({ subtitle_style: next })}
                      showPreview
                    />
                    <FormError className="mt-2.5">{prefs.errors.subtitle_style}</FormError>
                  </div>
                </SettingsGroup>
              </div>
            )}

            {!form && section === 'appearance' && (
              <div className="space-y-7">
                <SettingsGroup title="Theme">
                  <SettingRow
                    wideControl
                    title="Light or dark"
                    description="For this browser only. System follows your device."
                    control={<ThemeSwitcher variant="labeled" />}
                  />
                </SettingsGroup>

                <SettingsGroup title="Home">
                  <ToggleRow
                    title="Put next episodes in Continue watching"
                    description="One row for everything you’re in the middle of, latest first. When this is off, next episodes get their own row."
                    checked={values.combine_next_up ?? true}
                    onChange={(v) => set({ combine_next_up: v })}
                    error={prefs.errors.combine_next_up}
                  />
                </SettingsGroup>

                <SettingsGroup title="Notifications">
                  <ToggleRow
                    title="In-app notifications"
                    description="Shows the bell, for Watch Together invitations, news about your requests and alerts. It’s beside your name in the sidebar, or at the top on phones."
                    checked={values.notifications_enabled ?? true}
                    onChange={(v) => set({ notifications_enabled: v })}
                    error={prefs.errors.notifications_enabled}
                  />
                </SettingsGroup>

                <SettingsGroup title="Ratings and posters">
                  <ChipsRow<RatingSource>
                    title="Ratings"
                    description="Which scores to show on Home and on title pages"
                    options={RATING_SOURCE_OPTIONS.filter((o) => availableRatingSources.includes(o.id))}
                    selected={ratingSources}
                    clearLabel="Hide all"
                    onChange={(id) => set({ rating_sources: toggled(ratingSources, id) })}
                    error={prefs.errors.rating_sources}
                  >
                    {primarySource && (
                      <p className="mt-3 text-[13px] leading-relaxed text-ink-secondary">
                        New titles often have no score from your sources yet. Lune shows their TMDB score instead once
                        enough people have rated them (50 votes, or 10 for an episode), and switches to yours when there
                        is one. Filters and Top Rated use {primarySource} only.
                      </p>
                    )}
                  </ChipsRow>
                  <ChipsRow<PosterBadge>
                    title="Labels on posters"
                    description="Small labels over the artwork. None are on unless you pick them."
                    options={POSTER_BADGE_OPTIONS}
                    selected={values.poster_badges ?? []}
                    clearLabel="Clear all"
                    onChange={(id) => set({ poster_badges: toggled(values.poster_badges ?? [], id) })}
                    error={prefs.errors.poster_badges}
                  />
                </SettingsGroup>
              </div>
            )}

            {!form && section === 'account' && (
              <div className="space-y-7">
                <SettingsGroup title="You">
                  <SettingRow
                    title="Name"
                    description={<span className="break-words">{user.display_name}</span>}
                    control={formButton('name', 'Change', 'Change name')}
                  />
                  <SettingRow
                    title="Picture"
                    control={
                      <button
                        type="button"
                        data-form="picture"
                        onClick={() => setForm('picture')}
                        aria-label="Change picture"
                        title="Change picture"
                        className="block rounded-full cursor-pointer transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                      >
                        <ProfileAvatar
                          displayName={user.display_name}
                          username={user.username}
                          avatarUrl={user.avatar_url}
                          avatarIcon={user.avatar_icon}
                          size="md"
                        />
                      </button>
                    }
                  />
                  {ownsAccount && onOpenProfiles && (
                    <SettingRow
                      title="People on this account"
                      description="Separate history and limits, for children for example"
                      control={
                        <button
                          type="button"
                          onClick={() => void leaveFor(onOpenProfiles)}
                          aria-label="Manage people on this account"
                          className={ROW_BUTTON}
                        >
                          Manage
                        </button>
                      }
                    />
                  )}
                </SettingsGroup>

                <SettingsGroup title="Signing in">
                  {ownsAccount && (
                    <SettingRow title="Password" control={formButton('password', 'Change', 'Change password')} />
                  )}
                  {ownsAccount && (
                    <SettingRow
                      title="Two-step sign-in"
                      description={
                        !user.totp_enabled ? 'Off' : user.totp_required ? 'On. This server needs you to keep it on.' : 'On'
                      }
                      control={
                        !user.totp_enabled
                          ? formButton('two-step-on', 'Turn on', 'Turn on two-step sign-in')
                          : !user.totp_required
                            ? formButton('two-step-off', 'Turn off', 'Turn off two-step sign-in')
                            : undefined
                      }
                    />
                  )}
                  <SettingRow
                    title="Profile PIN"
                    description={user.is_kids ? 'Children’s profiles can’t have a PIN' : user.has_pin ? 'On' : 'Off'}
                    control={
                      user.is_kids ? undefined : user.has_pin ? (
                        <div className="flex gap-2">
                          {formButton('pin-off', 'Remove', 'Remove profile PIN')}
                          {formButton('pin', 'Change', 'Change profile PIN')}
                        </div>
                      ) : (
                        formButton('pin', 'Set', 'Set a profile PIN')
                      )
                    }
                  />
                </SettingsGroup>

                <SettingsGroup title="History">
                  <SettingRow
                    title="Bring in what you’ve watched"
                    description="From Plex, Jellyfin, Emby or a Lune file. You can save a copy of yours there too."
                    control={
                      <button
                        type="button"
                        onClick={() => setShowImporter(true)}
                        aria-label="Bring in what you’ve watched"
                        className={ROW_BUTTON}
                      >
                        Start
                      </button>
                    }
                  />
                </SettingsGroup>
              </div>
            )}

            {!form && section === 'about' && (
              <div className="space-y-7">
                <SettingsGroup>
                  <div className="pt-2 pb-5 flex items-center gap-4">
                    <LuneMark alt="" className="w-12 h-12 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[17px] font-semibold text-ink">Lune</div>
                      <div className="text-[13px] text-ink-secondary mt-0.5">{tagline || 'Your universe. Your media.'}</div>
                    </div>
                  </div>
                  {serverVersion && (
                    <SettingRow
                      title="Server version"
                      control={<span className="text-sm text-ink-secondary tabular-nums">{serverVersion}</span>}
                    />
                  )}
                  <SettingRow
                    title="Source code"
                    description="Free and open source, under the AGPL-3.0 licence"
                    control={
                      <a href="https://github.com/LuneServer" target="_blank" rel="noopener noreferrer" className={ROW_BUTTON}>
                        GitHub
                      </a>
                    }
                  />
                </SettingsGroup>

                <SettingsGroup title="Where the details come from">
                  <div className="py-4">
                    <a
                      href="https://www.themoviedb.org/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center min-h-11 -my-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tone/55"
                      aria-label="The Movie Database (TMDB)"
                    >
                      <img src="/tmdb-logo.svg" alt="TMDB" className="h-3.5 w-auto" />
                    </a>
                    <p className="mt-2 text-[13px] text-ink-secondary leading-relaxed">
                      This product uses the TMDB API but is not endorsed or certified by TMDB.
                    </p>
                  </div>
                  <div className="py-4">
                    <div className="text-[15px] font-semibold text-ink">IMDb</div>
                    <p className="mt-1 text-[13px] text-ink-secondary leading-relaxed">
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
              </div>
            )}
          </div>
        </div>

        <div
          role="status"
          className="pointer-events-none absolute inset-x-0 sm:left-60 bottom-[max(1.25rem,env(safe-area-inset-bottom))] flex justify-center"
        >
          {pill && (
            <span className="lune-glass lune-popover inline-flex items-center gap-2.5 h-11 px-[18px] rounded-full text-sm font-medium text-ink">
              {slow ? (
                <Loader2 className="w-4 h-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                <Check className="w-4 h-4" aria-hidden="true" />
              )}
              {pill}
            </span>
          )}
        </div>
      </div>

      {showImporter && (
        <WatchStateImportModal onClose={() => setShowImporter(false)} onImported={onWatchStateImported} />
      )}
    </div>
  );
}
