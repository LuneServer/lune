import {
  isSessionExpiredUnauthorized,
  notifyUnauthorized,
  parseRetryAfterSeconds,
  resetUnauthorizedNotice,
} from './sessionAuth.ts';

export interface SystemInfo {
  brand: string;
  tagline: string;
  version: string;
  edge_mode: string;
  public_url?: string;
  setup_required: boolean;
  auth_methods: string[];
  requests_enabled?: boolean;
  collections_enabled?: boolean;
  available_rating_sources?: RatingSource[];
  /** False when an admin has turned Watch Together off (absent on older servers). */
  watch_together_enabled?: boolean;
  /**
   * While setup_required: true when this browser must also enter the one-time setup code
   * printed in the server log (anything but a local-mode server reached from the LAN).
   */
  setup_token_required?: boolean;
  /** True when the server can describe a pairing code's device before it is approved. */
  device_approval_lookup?: boolean;
}

/** A media server members may import watch history from (approved by an administrator). */
export interface ImportServer {
  source: 'plex' | 'jellyfin' | 'emby';
  /** Canonical base URL, e.g. http://192.168.1.10:32400 */
  url: string;
  label?: string;
}

/** Which servers the current user may import from. */
export interface MyImportServers {
  /** Administrators may import from any address. */
  any_server: boolean;
  /** For members: the approved servers (empty for profiles that can only import JSON). */
  servers: ImportServer[];
}

/** The device behind a pairing code, shown before approving it. */
export interface PendingDevice {
  user_code: string;
  client_name: string;
  client_ip: string;
  requested_at: string;
  expires_at: string;
  /** The device asked from this browser's address, or both are on the local network. */
  same_network: boolean;
}

export type RatingSource = 'imdb' | 'rt_critic' | 'rt_audience' | 'metacritic' | 'tmdb';

export interface ExternalRatings {
  imdb?: number;
  imdb_votes?: number;
  rt_critic?: number;
  rt_critic_certified?: boolean;
  rt_audience?: number;
  metacritic?: number;
}

export interface RatingsConfig {
  imdb_enabled: boolean;
  mdblist_api_key?: string;
  has_mdblist_api_key: boolean;
  mdblist_from_env?: boolean;
}

export interface RatingsSyncReport {
  started_at: string;
  finished_at: string;
  duration_ms: number;
  imdb_downloaded?: boolean;
  imdb_not_modified?: boolean;
  imdb_matched: number;
  imdb_error?: string;
  mdblist_fetched: number;
  mdblist_rate_limited?: boolean;
  mdblist_error?: string;
}

export interface RatingsStats {
  total: number;
  imdb: number;
  rt_critic: number;
  rt_audience: number;
  metacritic: number;
}

export interface RatingsStatus {
  config: RatingsConfig;
  available_sources: RatingSource[];
  running: boolean;
  stats: RatingsStats;
  last_sync?: RatingsSyncReport;
  last_successful_at?: string;
}

export interface MDBListTestResult {
  ok: boolean;
  message: string;
  daily_limit?: number;
  requests_used?: number;
  patron_status?: string;
}

export type EdgeMode = 'local' | 'acme' | 'proxy' | 'tailscale';

export interface NetworkConfig {
  edge_mode: EdgeMode;
  active_edge_mode?: string;
  restart_required?: boolean;
  public_url: string;
  trusted_proxies: string;
  domain: string;
  acme_email: string;
  acme_staging: boolean;
  acme_wildcard?: boolean;
  acme_dns_provider: '' | 'cloudflare';
  cf_api_token: string;
  has_cf_api_token?: boolean;
  admin_lan_only?: boolean;
  ip_allowlist?: string;
  ip_blocklist?: string;
  crowdsec_enabled?: boolean;
  crowdsec_url?: string;
  crowdsec_api_key?: string;
  has_crowdsec_api_key?: boolean;
  airlock_enabled?: boolean;
  airlock_block_admin?: boolean;
  airlock_require_approval?: boolean;
  airlock_max_devices_per_user?: number;
}

export interface AirlockStatus {
  enabled: boolean;
  active: boolean;
  block_admin_routes: boolean;
  require_admin_approval: boolean;
  max_devices_per_user: number;
  active_device_count: number;
  pending_device_count: number;
  active_pairing_windows: number;
}

export interface AirlockDevice {
  id: string;
  label: string;
  user_id?: string;
  username?: string;
  kind: 'browser' | 'app' | string;
  pending?: boolean;
  created_at: string;
  last_seen_at: string;
  last_ip?: string;
  user_agent?: string;
  revoked_at?: string | null;
  revoke_reason?: string;
}

export interface AirlockPairWindow {
  code: string;
  pair_path: string;
  expires_at: string;
}

export interface CrowdSecStatus {
  enabled: boolean;
  connected: boolean;
  blocked_ips: number;
  blocked_ranges: number;
  blocked_total: number;
  blocked_hits: number;
  last_sync_at?: string;
  last_error?: string;
}

export interface CrowdSecTestResult {
  ok: boolean;
  message: string;
}

export interface IPBan {
  ip: string;
  reason: string;
  strikes: number;
  banned_at: string;
  expires_at?: string;
  permanent: boolean;
}

export interface TOTPSetupResponse {
  secret: string;
  otpauth_url: string;
  issuer: string;
  account: string;
  /** An earlier key that was never confirmed has just stopped working. */
  replaces_previous: boolean;
}

export interface TOTPEnableResponse {
  enabled: boolean;
  recovery_codes: string[];
}

export interface TranscoderStatus {
  ffmpeg_available: boolean;
  hw_accel: string;        // "vaapi" | "qsv" | "nvenc" | "videotoolbox" | "software"
  vaapi_device?: string;   // e.g. "/dev/dri/renderD128"
  hdr_tonemap: boolean;    // CPU zscale+tonemap
  tonemap_vaapi: boolean;  // GPU VA-API tone-mapping
  libplacebo: boolean;     // libplacebo Dolby Vision tone-mapping
  hevc_encode?: boolean;      // hardware HEVC encoder verified
  hevc_10bit_encode?: boolean; // hardware 10-bit HEVC (Main 10 / HDR) encoder verified
  av1_encode?: boolean;       // hardware AV1 encoder verified
  av1_10bit_encode?: boolean; // hardware 10-bit AV1 encoder verified
  probe_notes?: string[];  // startup probe diagnostics (e.g. EACCES or driver errors)
}

export interface StreamingConfig {
  /** Server-wide video transcoding switch (default true). Off: only Direct Play and Direct Stream. */
  transcoding_enabled?: boolean;
  /** Total upload budget for remote playback in Mbps (0 = off). Only applies when transcoding is available. */
  remote_budget_mbps?: number;
  max_global_transcodes: number; // 0 = unlimited
  max_user_transcodes: number;   // 0 = unlimited
  idle_timeout_minutes: number;  // 1..120
  /** Look up community intro/recap/credits timestamps on theintrodb.org and introdb.app (default true; the name predates TheIntroDB). */
  introdb_enabled?: boolean;
  /** Enable hardware HEVC (and 10-bit HDR passthrough) transcoding when server GPU and client support it (default true). */
  allow_hevc_encode?: boolean;
  /** Enable hardware AV1 transcoding when server GPU and client support it (default false). */
  allow_av1_encode?: boolean;
  transcoder?: TranscoderStatus;
}

export interface MaintenanceConfig {
  enabled: boolean;
  interval_hours: number;
  schedule_time?: string;
  cleanup_orphaned_artwork: boolean;
  artwork_grace_hours: number;
  cleanup_transcode_cache: boolean;
  subtitle_cache_days: number;
  prune_audit_logs: boolean;
  audit_retention_days: number;
  optimize_database: boolean;
  generate_chapter_thumbnails: boolean;
  /** Scrubbing preview sprite sheets (keyframe-only). Server default: false. */
  generate_trickplay?: boolean;
  /** Seconds between preview thumbnails (2–60, default 10). */
  trickplay_interval_seconds?: number;
  /** Preview thumbnail width in px (even, 160–480, default 320). */
  trickplay_width?: number;
  /** Refresh external ratings in full passes. Server default: true; older servers omit it. */
  sync_external_ratings?: boolean;
  /** Create an online SQLite database backup in full passes. Server default: true; older servers omit it. */
  backup_database?: boolean;
  /** Number of scheduled SQLite backups to retain (1–90, default 7). */
  backup_retention_count?: number;
}

export type MaintenanceTask =
  | 'artwork'
  | 'transcode_cache'
  | 'audit'
  | 'chapter_thumbnails'
  | 'trickplay'
  | 'optimize_db'
  | 'ratings'
  | 'backup';

export interface MaintenanceProgress {
  stage: string;
  label: string;
  detail?: string;
  completed: number;
  total: number;
  percent: number;
  step: number;
  total_steps: number;
}

export interface MaintenanceRunReport {
  started_at: string;
  finished_at: string;
  duration_ms: number;
  trigger: 'scheduled' | 'manual' | 'resume' | 'new_media' | string;
  task?: MaintenanceTask | string;
  canceled?: boolean;
  skipped_artwork_scan_busy?: boolean;
  skipped_chapters_busy?: boolean;
  artwork_files_removed: number;
  artwork_bytes_freed: number;
  transcode_items_removed: number;
  transcode_bytes_freed: number;
  audit_events_pruned: number;
  database_optimized: boolean;
  chapter_thumbnails_generated: number;
  chapter_thumbnails_existing?: number;
  chapter_thumbnails_total?: number;
  chapter_thumbnails_missing_files?: number;
  /** Chapters FFmpeg could not extract; skipped until the file changes. */
  chapter_thumbnails_failed?: number;
  skipped_trickplay_busy?: boolean;
  trickplay_generated?: number;
  trickplay_existing?: number;
  trickplay_total?: number;
  trickplay_failed?: number;
  /** Total on-disk size of all current scrubbing preview sets. */
  trickplay_bytes?: number;
  ratings_synced?: boolean;
  ratings_imdb_matched?: number;
  ratings_mdblist_fetched?: number;
  database_backed_up?: boolean;
  backup_file?: string;
  backups_pruned?: number;
  backups_bytes?: number;
  errors?: string[];
  /** Overall result; `skipped` means nothing requested could run (older servers omit it). */
  outcome?: 'completed' | 'partial' | 'skipped' | 'canceled' | string;
  /** Tasks that did not run or yielded part-way, with a human-readable reason. */
  skipped?: MaintenanceSkippedTask[];
}

export interface MaintenanceSkippedTask {
  task: MaintenanceTask | string;
  /** e.g. "Library scan in progress", "Playback in progress", "FFmpeg not available". */
  reason: string;
}

export interface BackupMetadata {
  schema_migrations: number;
  user_count: number;
  library_count: number;
  media_item_count: number;
}

export interface BackupEntry {
  name: string;
  size_bytes: number;
  created_at: string;
  kind: 'backup' | 'pre_restore' | string;
}

export interface StagedRestoreInfo {
  source_name: string;
  staged_at: string;
  size_bytes: number;
  metadata: BackupMetadata;
}

export interface BackupList {
  backups: BackupEntry[];
  total_bytes: number;
  staged_restore?: StagedRestoreInfo;
  restart_required: boolean;
}

export interface CreateBackupResponse extends BackupList {
  backup: BackupEntry;
}

export interface MaintenanceTaskResult {
  finished_at: string;
  outcome: 'completed' | 'skipped' | 'canceled' | 'failed' | string;
  reason?: string;
  error?: string;
  items_removed?: number;
  bytes_freed?: number;
  events_pruned?: number;
  generated?: number;
  existing?: number;
  total?: number;
  missing_files?: number;
  failed?: number;
  total_bytes?: number;
  backup_bytes?: number;
  imdb_matched?: number;
  mdblist_fetched?: number;
  backup_file?: string;
  backups_pruned?: number;
}

export interface MaintenanceStatus {
  config: MaintenanceConfig;
  running: boolean;
  progress?: MaintenanceProgress;
  last_run?: MaintenanceRunReport;
  /** Most recent full housekeeping pass (excludes single-task manual runs). */
  last_full_run?: MaintenanceRunReport;
  /** Most recent outcome per task, preserved across single-task runs. */
  task_results?: Partial<Record<MaintenanceTask, MaintenanceTaskResult>>;
  next_run_at?: string;
  server_timezone?: string;
  /** True while chapter still generation is paused and will resume once playback/scans end. */
  chapters_resume_pending?: boolean;
  /** True while a chapter stills / trickplay pass for newly scanned media waits for the server to be idle. */
  new_media_pending?: boolean;
  /** Pending database restore staged to be applied on next server restart. */
  staged_restore?: StagedRestoreInfo;
  /** True when a staged database restore is waiting for a server restart. */
  restart_required?: boolean;
}

export interface HealthStatus {
  status: string;
  version?: string;
  edge_mode?: string;
  database_ok: boolean;
  uptime_seconds?: number;
}

export type PosterBadge = 'resolution' | 'hdr' | 'dual_audio' | 'seasons' | 'rating';

export type SubtitleSize = 'small' | 'medium' | 'large';
export type SubtitleColor = 'white' | 'yellow' | 'cyan' | 'green' | 'magenta';

/** Synced across clients via user preferences. */
export interface SubtitleStyle {
  size: SubtitleSize;
  color: SubtitleColor;
  background: boolean;
  outline: boolean;
}

export interface UserPreferences {
  audio_language?: string;
  subtitle_language?: string;
  subtitles_enabled: boolean;
  autoplay_next: boolean;
  max_bitrate?: number;
  combine_next_up?: boolean;
  /** Draw chapter tick marks on the player scrub bar (default true). */
  show_chapter_markers?: boolean;
  poster_badges?: PosterBadge[];
  /** Auto-skip modes for PlaybackPlan.segments (defaults: intro/recap 'countdown', credits 'off'). */
  auto_skip_intro?: AutoSkipMode;
  auto_skip_recap?: AutoSkipMode;
  /** Episodes only: outro (credits) and preview segments. */
  auto_skip_credits?: AutoSkipMode;
  /** Omitted until first saved; omitting it on update keeps the stored value. */
  subtitle_style?: SubtitleStyle;
  /**
   * Anime-library items only: 'subbed' (default; Japanese audio + full subtitles) or 'dubbed'
   * (main-language audio + Signs & Songs). Replaces audio_language / subtitles_enabled for anime.
   * Always returned by current servers; omitting it on update keeps the stored value.
   */
  anime_audio?: AnimeAudioMode;
  /** Rating sources shown on the Home hero banner and media pages (default ['imdb']). */
  rating_sources?: RatingSource[];
  /** Show the in-app notifications bell and receive inbox alerts (default true). */
  notifications_enabled?: boolean;
}

export type AnimeAudioMode = 'subbed' | 'dubbed';

/** 'off' shows the Skip button only, 'countdown' skips after 5 s (cancellable), 'instant' skips at once. */
export type AutoSkipMode = 'off' | 'countdown' | 'instant';

/** A skippable span in PlaybackPlan.segments (chapter markers first, then TheIntroDB, then IntroDB). */
export interface SkipSegment {
  kind: 'intro' | 'recap' | 'outro' | 'preview';
  start_ms: number;
  end_ms: number;
  source: 'chapter' | 'theintrodb' | 'introdb';
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  avatar_url?: string;
  avatar_icon?: string;
  all_libraries?: boolean;
  can_request?: boolean;
  auto_approve_requests?: boolean;
  totp_enabled?: boolean;
  totp_required?: boolean;
  max_content_rating?: string;
  is_kids?: boolean;
  has_pin?: boolean;
  is_managed?: boolean;
  household_visible?: boolean;
  preferences?: UserPreferences;
}

export interface ProfileSummary {
  id: string;
  display_name: string;
  avatar_url?: string;
  avatar_icon?: string;
  is_kids: boolean;
  has_pin: boolean;
  is_managed?: boolean;
  max_content_rating?: string;
  current: boolean;
  /** What switching to this profile needs from the caller: its own PIN, the household owner's PIN, or the owner's password. */
  switch_requires?: 'pin' | 'owner_pin' | 'owner_password';
}

/** X-Lune-Profile-Auth-Error values the server sends on profile PIN / owner-approval 401s. */
export type ProfileAuthError =
  | 'pin_required'
  | 'invalid_pin'
  | 'owner_pin_required'
  | 'owner_password_required'
  | 'invalid_owner_password'
  | 'current_pin_required'
  | 'invalid_current_password';

export interface CreateProfileRequest {
  display_name: string;
  avatar_icon?: string;
  is_kids?: boolean;
  max_content_rating?: string;
  pin?: string;
  all_libraries?: boolean;
  library_ids?: string[];
}

export interface UpdateProfileRequest {
  display_name?: string;
  avatar_icon?: string;
  is_kids?: boolean;
  max_content_rating?: string;
  pin?: string;
  all_libraries?: boolean;
  library_ids?: string[];
}

export interface UserProfile extends User {
  all_libraries: boolean;
  library_ids: string[];
  preferences: UserPreferences;
  active_sessions: number;
  last_login_at?: string;
  created_at: string;
  updated_at: string;
}

export interface SessionInfo {
  id: string;
  client_name: string;
  client_kind: string;
  ip_address: string;
  expires_at: string;
  last_seen_at: string;
  current: boolean;
}

export interface ScanStatus {
  library_id: string;
  running: boolean;
  scanned: number;
  /** Candidate files found for this scan; 0/undefined until the directory walk finishes. */
  total?: number;
  added: number;
  updated: number;
  removed: number;
  skipped: number;
  errors: number;
  last_error?: string;
  error_samples?: { path?: string; message: string }[];
  target_path?: string;
  started_at?: string;
  finished_at?: string;
}

export type NotificationProvider = 'discord' | 'ntfy' | 'pushover' | 'smtp' | 'webhook';

export interface NotificationEventDefinition {
  type: string;
  category: string;
  label: string;
  description: string;
}

export interface NotificationChannelConfig {
  // Discord
  webhook_url?: string;
  has_webhook_url?: boolean;
  webhook_url_hint?: string;
  username?: string;
  avatar_url?: string;

  // ntfy
  server_url?: string;
  topic?: string;
  token?: string;
  has_token?: boolean;
  password?: string;
  has_password?: boolean;
  priority?: number;
  tags?: string;

  // Pushover
  api_token?: string;
  has_api_token?: boolean;
  user_key?: string;
  has_user_key?: boolean;
  device?: string;
  sound?: string;

  // SMTP / Email
  host?: string;
  port?: number;
  from?: string;
  to?: string;
  tls_mode?: 'starttls' | 'tls' | 'none';
  skip_tls_verify?: boolean;

  // Generic Signed Webhook
  url?: string;
  secret?: string;
  has_secret?: boolean;
  headers?: Record<string, string>;
}

export interface NotificationChannel {
  id: string;
  name: string;
  provider: NotificationProvider;
  enabled: boolean;
  events: string[];
  config: NotificationChannelConfig;
  last_event?: string;
  last_sent_at?: string;
  last_error?: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationTestResult {
  ok: boolean;
  status_code?: number;
  latency_ms: number;
  error?: string;
}

export interface APIKeyScopeDefinition {
  scope: string;
  label: string;
  description: string;
}

export interface ScopedAPIKey {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  status: 'active' | 'expired' | 'revoked';
  created_by: string;
  expires_at?: string;
  last_used_at?: string;
  last_used_ip?: string;
  revoked_at?: string;
  created_at: string;
}

export interface UserNotification {
  id: string;
  kind: string;
  title: string;
  body?: string;
  severity: 'info' | 'success' | 'warning' | 'error';
  action_path?: string;
  read: boolean;
  read_at?: string;
  created_at: string;
}

/** Whole-number scan progress (0-100), or null while the total is unknown. */
export function scanPercent(scan?: ScanStatus | null): number | null {
  if (!scan?.running || !scan.total || scan.total <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((scan.scanned / scan.total) * 100)));
}

export interface Library {
  id: string;
  name: string;
  kind: 'movies' | 'shows' | 'anime' | 'music' | 'other';
  root_path: string;
  paths?: string[];
  ignore_patterns?: string[];
  item_count: number;
  scan: ScanStatus;
  created_at: string;
}

export interface CreateLibraryPayload {
  name: string;
  kind: Library['kind'];
  root_path?: string;
  paths?: string[];
  ignore_patterns?: string[];
}

export interface UpdateLibraryPayload {
  name?: string;
  paths?: string[];
  ignore_patterns?: string[];
}

export interface MediaFolder {
  name: string;
  path: string;
  has_children: boolean;
  library_id?: string;
  library_name?: string;
}

export interface MediaFolderListing {
  root: string;
  root_exists: boolean;
  path: string;
  parent?: string;
  folders: MediaFolder[];
  truncated?: boolean;
}

export interface ChapterInfo {
  index: number;
  title?: string;
  start_ms: number;
  end_ms: number;
  kind: 'intro' | 'outro' | 'recap' | 'preview' | 'chapter';
  thumbnail_url?: string;
}

export interface MediaItemSummary {
  id: string;
  library_id: string;
  kind: string;
  title: string;
  original_title?: string;
  year?: number;
  series_title?: string;
  season_number?: number;
  episode_number?: number;
  absolute_episode_number?: number;
  release_group?: string;
  edition?: string;
  version_label?: string;
  version_count?: number;
  container?: string;
  duration_ms: number;
  video_codec?: string;
  video_width?: number;
  video_height?: number;
  video_hdr?: string;
  audio_codec?: string;
  audio_channels?: number;
  audio_languages?: string[];
  dual_audio?: boolean;
  poster_url?: string;
  backdrop_url?: string;
  overview?: string;
  rating?: number;
  /** TMDB vote count behind `rating`; omitted when unknown. Gates the TMDB rating fallback. */
  rating_votes?: number;
  external_ratings?: ExternalRatings;
  content_rating?: string;
  genres?: string[];
  created_at: string;
  /** Relevance when listed for a search (`q`): higher is better, comparable with series results of the same query. */
  search_score?: number;
}

export interface StreamInfo {
  index: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  profile?: string;
  language?: string;
  title?: string;
  width?: number;
  height?: number;
  hdr?: string;
  channels?: number;
  channel_layout?: string;
  default?: boolean;
  forced?: boolean;
}

export interface CreditPerson {
  name: string;
  role?: string;
  department?: string;
  photo_url?: string;
}

export interface MediaVersionSummary {
  id: string;
  edition?: string;
  version_label: string;
  container?: string;
  video_codec?: string;
  video_width?: number;
  video_height?: number;
  video_hdr?: string;
  audio_codec?: string;
  audio_channels?: number;
  bitrate?: number;
  file_size?: number;
  duration_ms?: number;
}

export interface CollectionRef {
  id: string;
  name: string;
  poster_url?: string;
  item_count: number;
}

export interface CollectionSummary {
  id: string;
  name: string;
  sort_name?: string;
  overview?: string;
  poster_url?: string;
  backdrop_url?: string;
  tmdb_collection_id?: number;
  source: 'manual' | 'tmdb' | string;
  item_count: number;
  created_at: string;
  updated_at: string;
}

export interface CollectionDetail extends CollectionSummary {
  items: MediaItemSummary[];
}

export interface CollectionsConfig {
  enabled: boolean;
  auto_tmdb_collections: boolean;
}

export type ImportSource = 'plex' | 'jellyfin' | 'emby' | 'json';

export interface TestImportConnectionRequest {
  source: 'plex' | 'jellyfin' | 'emby';
  server_url: string;
  token?: string;
  username?: string;
  password?: string;
}

export interface RemoteImportUser {
  id: string;
  name: string;
  is_admin?: boolean;
}

export interface TestImportConnectionResult {
  ok: boolean;
  source: string;
  server_name?: string;
  version?: string;
  section_count?: number;
  users?: RemoteImportUser[];
  message?: string;
}

export interface WatchStateItem {
  kind: 'movie' | 'episode';
  title: string;
  year?: number;
  series_title?: string;
  season_number?: number;
  episode_number?: number;
  tmdb_id?: string;
  imdb_id?: string;
  episode_tmdb_id?: string;
  episode_imdb_id?: string;
  position_ms: number;
  duration_ms?: number;
  completed: boolean;
  play_count?: number;
  last_played_at?: string;
  is_favorite?: boolean;
  in_watchlist?: boolean;
}

export interface WatchStateExport {
  version: number;
  exported_at: string;
  server_version?: string;
  username?: string;
  items: WatchStateItem[];
}

export interface WatchStateImportRequest {
  source: ImportSource;
  server_url?: string;
  token?: string;
  username?: string;
  password?: string;
  remote_user_id?: string;
  data?: WatchStateExport;
  dry_run?: boolean;
  overwrite?: boolean;
}

export interface WatchStateMatchDetail {
  kind: string;
  title: string;
  series_title?: string;
  season_number?: number;
  episode_number?: number;
  year?: number;
  status: 'applied' | 'would_apply' | 'skipped' | 'unmatched' | string;
  matched_item_id?: string;
  matched_title?: string;
  matched_by?: string;
  reason?: string;
}

export interface WatchStateImportResult {
  source: string;
  dry_run: boolean;
  overwrite: boolean;
  total_source_items: number;
  matched: number;
  unmatched: number;
  applied: number;
  skipped: number;
  progress_updated: number;
  favorites_added: number;
  watchlist_added: number;
  details: WatchStateMatchDetail[];
  details_truncated?: boolean;
}

export interface MediaItemDetail extends MediaItemSummary {
  overview?: string;
  tagline?: string;
  content_rating?: string;
  release_date?: string;
  rating?: number;
  /** TMDB vote count behind `rating`; omitted when unknown. Gates the TMDB rating fallback. */
  rating_votes?: number;
  genres: string[];
  directors: string[];
  writers: string[];
  studios: string[];
  cast: CreditPerson[];
  tmdb_id?: string;
  imdb_id?: string;
  sort_title?: string;
  /** Metadata fields an admin edited and locked; scans and refreshes keep their values. */
  locked_fields?: ItemLockableField[];
  file_path?: string;
  file_size: number;
  bitrate: number;
  streams: StreamInfo[];
  chapters?: ChapterInfo[];
  audio_tracks?: AudioTrack[];
  subtitles?: SubtitleStream[];
  selected_audio_index?: number;
  selected_subtitle_index?: number;
  progress?: PlaybackProgress;
  in_watchlist?: boolean;
  is_favorite?: boolean;
  versions?: MediaVersionSummary[];
  collections?: CollectionRef[];
}

export interface DirectLink {
  stream_url: string;
  download_url: string;
  filename: string;
  expires_at: string;
}

export interface PlaybackLaunchOptions {
  audioStreamIndex?: number;
  subtitleIndex?: number | null;
  burnSubtitleStreamIndex?: number;
  startPositionMS?: number;
}

// --- Watch Together ---------------------------------------------------------------------------

/** `lobby`: everyone is getting ready; the room starts once all have voted (or the host starts it). */
export type TogetherRoomStateKind = 'lobby' | 'playing' | 'paused' | 'waiting';
export type TogetherMemberStatus = 'loading' | 'ready' | 'buffering' | 'away';
export type TogetherControlMode = 'everyone' | 'host';
export type TogetherActionKind =
  | 'play'
  | 'pause'
  | 'seek'
  | 'set_item'
  | 'stall'
  | 'resume'
  | 'ready'
  | 'unready'
  | 'start';
/** Lobby: `ready`/`unready` are start votes (anyone); `start` is the host starting without waiting. */
export type TogetherControlAction = 'play' | 'pause' | 'seek' | 'set_item' | 'ready' | 'unready' | 'start';

export interface TogetherMember {
  id: string;
  user_id: string;
  display_name: string;
  avatar_url?: string;
  avatar_icon?: string;
  is_host: boolean;
  status: TogetherMemberStatus;
  /** False when the room's current item is outside this member's libraries or rating limit. */
  can_watch: boolean;
  /** Voted to start while the room is in its lobby. */
  start_ready: boolean;
  /** Their player has given up on this item. */
  playback_failed?: boolean;
  position_ms: number;
  joined_at: string;
}

/** Someone invited to the room who hasn't answered yet. */
export interface TogetherRoomInvitee {
  user_id: string;
  display_name: string;
  avatar_url?: string;
  avatar_icon?: string;
  invited_by: string;
  invited_at: string;
}

/** An invite waiting for the signed-in user. */
export interface TogetherInvite {
  room_id: string;
  code: string;
  item_id: string;
  state: TogetherRoomStateKind;
  from_user_id: string;
  from_display_name: string;
  from_avatar_url?: string;
  from_avatar_icon?: string;
  member_count: number;
  invited_at: string;
}

export type TogetherInvitePolicy = 'everyone' | 'favourites' | 'nobody';

export interface TogetherPerson {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  avatar_icon?: string;
  favourite: boolean;
  /** A profile in your own household. */
  household: boolean;
  last_watched_at?: string;
}

export interface TogetherGroup {
  id: string;
  name: string;
  members: TogetherPerson[];
}

export interface TogetherPeople {
  people: TogetherPerson[];
  groups: TogetherGroup[];
  invite_policy: TogetherInvitePolicy;
}

export type TogetherInviteStatus = 'invited' | 'already_here' | 'cant_watch' | 'unavailable';

export interface TogetherInviteResult {
  /** Display name, or the username as typed when they couldn't be invited. */
  name: string;
  user_id?: string;
  status: TogetherInviteStatus;
}

export interface TogetherAction {
  kind: TogetherActionKind;
  member_id?: string;
  display_name?: string;
  position_ms: number;
  at: string;
}

/**
 * Full Watch Together room state. While `state === 'playing'`, the expected position is
 * `position_ms + max(0, serverNow - anchor_server_time_ms)`; an anchor in the future is a
 * synchronized start (hold at `position_ms` until then).
 */
export interface TogetherRoom {
  id: string;
  code: string;
  seq: number;
  epoch: number;
  item_id: string;
  state: TogetherRoomStateKind;
  position_ms: number;
  anchor_server_time_ms: number;
  server_time_ms: number;
  duration_ms?: number;
  control_mode: TogetherControlMode;
  wait_for_all: boolean;
  locked: boolean;
  host_member_id: string;
  max_participants: number;
  members: TogetherMember[];
  invited: TogetherRoomInvitee[];
  last_action?: TogetherAction;
  created_at: string;
}

export interface TogetherRoomResponse {
  room: TogetherRoom;
  member_id: string;
}

export interface TogetherRoomSummary {
  id: string;
  code: string;
  item_id: string;
  state: TogetherRoomStateKind;
  host_display_name: string;
  member_count: number;
}

export interface TogetherOverview {
  current?: TogetherRoomResponse;
  joinable: TogetherRoomSummary[];
  /** Rooms people have invited you to, newest first. */
  invites: TogetherInvite[];
}

export interface TogetherHeartbeatAck {
  server_time_ms: number;
  seq: number;
  epoch: number;
}

export interface WatchTogetherConfig {
  enabled: boolean;
  max_participants: number;
}

export type DiscoverFilterKind = 'genre' | 'person' | 'studio';

export interface DiscoverFilter {
  kind: DiscoverFilterKind;
  value: string;
}

export interface PlaybackProgress {
  item_id: string;
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  play_count: number;
  last_played_at?: string;
  session_stopped?: boolean;
}

export interface ContinueWatchingItem {
  item: MediaItemSummary;
  progress: PlaybackProgress;
}

export interface NextUpItem {
  item: MediaItemSummary;
  last_played_at: string;
  /** Last play, or the next episode's added time when it arrived after that play; Next Up sorts by it. Absent on older servers. */
  activity_at?: string;
  /** The next episode was added after the user last watched the series. */
  new_episode?: boolean;
}

export interface NextUpResponse {
  items: NextUpItem[];
}

export interface LibraryFacets {
  genres: string[];
  content_ratings: string[];
  years: number[];
  has_4k: boolean;
  has_hdr: boolean;
  has_dual_audio: boolean;
}

export interface LibraryFilters {
  genre?: string;
  content_rating?: string;
  min_rating?: number;
  year?: number;
  decade?: number;
  resolution?: '4k' | '1080p' | '720p';
  hdr?: boolean;
  dual_audio?: boolean;
  watched?: 'watched' | 'unwatched';
  /** Only titles among the user's favourites. */
  favorite?: boolean;
}

/** Where titles with one first letter start in a list sorted by name. */
export interface TitleLetter {
  /** "A" to "Z", "#" for digits and symbols (sorted before A), "other" for accents and other scripts (after Z). */
  letter: string;
  offset: number;
  count: number;
}

/** `relevance` (best match first) only applies with a search query, where it is the server's default. */
export type SortOption = 'relevance' | 'title' | 'recent' | 'year' | 'rating';

export interface AudioTrack {
  index: number;
  codec: string;
  language?: string;
  title?: string;
  channels?: number;
  channel_layout?: string;
  default?: boolean;
  is_atmos?: boolean;
}

export interface SubtitleStream {
  index: number;
  language: string;
  label: string;
  format?: string;
  source?: 'sidecar' | 'embedded' | 'burn_in';
  forced?: boolean;
  /** Also describes sounds, for people who are hard of hearing (SDH). */
  hearing_impaired?: boolean;
  requires_burn_in?: boolean;
  stream_index?: number;
  url: string;
  /** A sidecar's file name, without its folder. Only item details for admins have it. */
  file_name?: string;
}

export interface SeriesTrackPreference {
  has_override: boolean;
  library_id: string;
  series_title: string;
  audio_language?: string;
  audio_title?: string;
  subtitle_mode?: '' | 'off' | 'track';
  subtitle_language?: string;
  subtitle_title?: string;
  subtitle_forced?: boolean;
  updated_at?: string;
}

export interface UpdateSeriesTrackPreferenceInput {
  library_id: string;
  series_title: string;
  audio_language?: string;
  audio_title?: string;
  subtitle_mode?: '' | 'off' | 'track';
  subtitle_language?: string;
  subtitle_title?: string;
  subtitle_forced?: boolean;
}

export interface ItemSubtitlesMutation {
  subtitles: SubtitleStream[];
  added?: {
    index: number;
    language: string;
    label: string;
    format: string;
    forced?: boolean;
    sdh?: boolean;
  };
}

/**
 * Each sheet is a `columns` x `rows` grid of `thumb_width` x `thumb_height` tiles in row-major
 * order; tile n lives on sheet n/(columns*rows). Tile n starts at `timestamps_ms[n]` when the
 * server dropped near-duplicate tiles, otherwise at n*interval_ms, and lasts until the next tile.
 */
export interface TrickplayInfo {
  /** Sheet image format: avif (default on most servers), webp, or jpg. */
  format?: 'avif' | 'webp' | 'jpg';
  timestamps_ms?: number[];
  interval_ms: number;
  thumb_width: number;
  thumb_height: number;
  columns: number;
  rows: number;
  thumb_count: number;
  sheet_urls: string[];
}

export interface PlaybackPlan {
  session_id: string;
  item_id: string;
  mode: 'direct' | 'remux' | 'transcode';
  reason: string;
  video_copy?: boolean;
  audio_copy?: boolean;
  hw_accel?: string;
  /** Output video codec chosen for a transcode ("h264" | "hevc" | "av1"). */
  target_video_codec?: 'h264' | 'hevc' | 'av1' | string;
  /** True when an HDR source is re-encoded in 10-bit HDR without SDR tone-mapping. */
  hdr_preserved?: boolean;
  /** How an HDR source is tone-mapped in a transcode; absent for SDR, HDR passthrough, or non-transcode playback. */
  hdr_tonemap?: 'gpu' | 'libplacebo' | 'cpu' | 'basic';
  stream_url: string;
  mime_type: string;
  audio_tracks: AudioTrack[];
  subtitles: SubtitleStream[];
  selected_audio_index?: number;
  selected_subtitle_index?: number;
  burn_subtitle_stream_index?: number;
  chapters?: ChapterInfo[];
  /** Skippable spans; older servers omit it (fall back to skippable chapters). */
  segments?: SkipSegment[];
  /** Scrubbing preview sprite sheets, present once maintenance has generated them. */
  trickplay?: TrickplayInfo;
  /** The server may re-encode video (FFmpeg available and the Transcoding setting on). */
  transcode_enabled: boolean;
  resume_position_ms: number;
  duration_ms: number;
  expires_at: string;
  /** Client is outside the local network for quality purposes. */
  remote?: boolean;
  /** The server could start a transcode for this session now; auto quality changes are skipped when false. */
  can_transcode?: boolean;
  /** Effective bitrate limit in bits/s (0 or absent = none). */
  limit_bitrate?: number;
  /** What lowered quality below the source; absent when the source plays as is. */
  limited_by?: PlaybackLimitReason;
}

export type PlaybackLimitReason = 'client' | 'auto' | 'auto_step_down' | 'user_cap' | 'budget';

export interface PlaybackOptions {
  max_bitrate?: number;
  max_height?: number;
  audio_stream_index?: number;
  supports_client_audio_selection?: boolean;
  burn_subtitle_stream_index?: number;
  start_position_ms?: number;
  force_transcode?: boolean;
  /** Marks max_bitrate as picked automatically (probe or step-down); omit for a manual choice. */
  quality_reason?: 'auto' | 'auto_step_down';
}

export interface AdminUser {
  id: string;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  disabled: boolean;
  all_libraries: boolean;
  library_ids: string[];
  can_request?: boolean;
  auto_approve_requests?: boolean;
  totp_enabled?: boolean;
  totp_required?: boolean;
  max_content_rating?: string;
  is_kids?: boolean;
  has_pin?: boolean;
  is_managed?: boolean;
  owner_id?: string;
  household_visible?: boolean;
  /** Bitrate cap (bits/s) for playback from outside the local network; 0 = no cap. */
  remote_max_bitrate?: number;
  avatar_url?: string;
  avatar_icon?: string;
  active_sessions: number;
  last_login_at?: string;
  created_at: string;
  updated_at: string;
}

export interface Invite {
  id: string;
  token_prefix: string;
  label?: string;
  role: 'admin' | 'member';
  all_libraries: boolean;
  require_totp?: boolean;
  library_ids: string[];
  max_uses: number;
  use_count: number;
  status: 'active' | 'expired' | 'exhausted' | 'revoked';
  created_by?: string;
  expires_at: string;
  revoked_at?: string;
  created_at: string;
}

export interface CreateInviteResponse {
  invite: Invite;
  token: string;
  invite_path: string;
  knock_path?: string;
}

export interface InviteInspect {
  valid: boolean;
  label?: string;
  role: 'admin' | 'member';
  all_libraries: boolean;
  require_totp?: boolean;
  remaining_uses: number;
  expires_at: string;
}

export type HistoryStatus = 'watched' | 'engaged' | 'abandoned';

export interface PlaybackHistoryEntry {
  id: string;
  user_id: string;
  username?: string;
  display_name?: string;
  avatar_url?: string;
  avatar_icon?: string;
  item_id: string;
  library_id?: string;
  kind: string;
  title: string;
  series_title?: string;
  year?: number;
  season_number?: number;
  episode_number?: number;
  /** direct, remux or transcode. */
  mode?: string;
  client_name?: string;
  client_ip?: string;
  network?: 'local' | 'remote';
  hw_accel?: string;
  video_codec?: string;
  video_width?: number;
  video_height?: number;
  video_hdr?: string;
  audio_codec?: string;
  audio_channels?: number;
  bitrate?: number;
  started_at: string;
  ended_at: string;
  watched_ms: number;
  position_ms: number;
  duration_ms: number;
  completed: boolean;
  status: HistoryStatus;
  /** With `item_state`: the title as it is now; absent when it was removed or is no longer visible. */
  item?: MediaItemSummary;
  /** With `item_state`: where the user has got to since, across all sessions. */
  progress?: PlaybackProgress;
}

/** Filters shared by the history list and the statistics (stats always reflect the same filters). */
export interface HistoryFilters {
  /** Rolling window in days; 0 = all time. Ignored when from/to are set. */
  days?: number;
  /** Inclusive YYYY-MM-DD dates in the viewer's time zone. */
  from?: string;
  to?: string;
  q?: string;
  mode?: string;
  kind?: string;
  client?: string;
  status?: string;
  /** Admin only. */
  user_id?: string;
  /** One item (movie or episode). */
  item_id?: string;
  /** One series: both are needed. */
  series_library_id?: string;
  series_title?: string;
}

/** What a drill-down Insights page is about. */
export type InsightSubject =
  | { kind: 'user'; userId: string }
  | { kind: 'item'; itemId: string }
  | { kind: 'series'; libraryId: string; title: string };

/** The history filters that pin a drill-down page to its subject. */
export function subjectFilters(s?: InsightSubject): Pick<HistoryFilters, 'user_id' | 'item_id' | 'series_library_id' | 'series_title'> {
  if (!s) return {};
  if (s.kind === 'user') return { user_id: s.userId };
  if (s.kind === 'item') return { item_id: s.itemId };
  return { series_library_id: s.libraryId, series_title: s.title };
}

export type HistorySortField = 'date' | 'content' | 'user' | 'duration' | 'progress';

export interface HistoryPage {
  entries: PlaybackHistoryEntry[];
  total: number;
  /** Pass back as `as_of` for later pages so new sessions don't shift them. */
  as_of: string;
}

export interface HistoryPageParams {
  limit?: number;
  offset?: number;
  sort?: HistorySortField;
  order?: 'asc' | 'desc';
  /** Hide sessions under 30s that weren't finished. */
  plays_only?: boolean;
  as_of?: string;
  /** Adds `item` and `progress` to each entry (personal history only). */
  item_state?: boolean;
}

export interface PlaybackSummary {
  plays: number;
  watched_ms: number;
  unique_items: number;
  unique_users: number;
  avg_session_ms: number;
  completed_plays: number;
  hdr_plays: number;
  first_played_at?: string;
  last_played_at?: string;
}

export interface PlaybackTitleStat {
  /** series, episode, movie, … */
  kind: string;
  /** The item, or for a series its most recently played episode. */
  item_id: string;
  library_id: string;
  /** Item title, or the series title for a series. */
  title: string;
  series_title?: string;
  year?: number;
  season_number?: number;
  episode_number?: number;
  plays: number;
  watched_ms: number;
}

export interface PlaybackStats extends PlaybackSummary {
  /** The same filters over the equally long range just before; absent for all time. */
  previous?: PlaybackSummary;
  peak_concurrent: number;
  local_plays: number;
  remote_plays: number;
  by_mode: { mode: string; plays: number; watched_ms: number }[];
  top_titles: PlaybackTitleStat[];
  /** One entry per day of the range (zero-filled), in the viewer's time zone. */
  daily: { day: string; plays: number; watched_ms: number }[];
  by_user?:
    | { user_id: string; username: string; display_name?: string; avatar_url?: string; avatar_icon?: string; plays: number; watched_ms: number }[]
    | null;
  by_client: { client: string; plays: number; watched_ms: number }[];
  quality: { label: string; plays: number }[];
  /** 7 rows (Sunday first) of 24 hourly play counts in the viewer's time zone. */
  heatmap: number[][];
}

export interface HistoryOptions {
  clients: string[];
  users?: { user_id: string; username: string; display_name?: string; avatar_url?: string; avatar_icon?: string }[];
}

function historyQuery(f: HistoryFilters, extra: Record<string, string | number | undefined> = {}): string {
  const p = new URLSearchParams();
  const set = (k: string, v: string | number | undefined) => {
    if (v !== undefined && v !== '' && v !== 0) p.set(k, String(v));
  };
  set('days', f.from || f.to ? 0 : f.days);
  set('from', f.from);
  set('to', f.to);
  set('q', f.q?.trim());
  set('mode', f.mode);
  set('kind', f.kind);
  set('client', f.client);
  set('status', f.status);
  set('user_id', f.user_id);
  set('item_id', f.item_id);
  set('series_library_id', f.series_library_id);
  set('series_title', f.series_title);
  // Dates and day/hour buckets follow the viewer's clock. The zone name keeps them right across
  // daylight-saving changes; the offset (minutes ahead of UTC) is the fallback.
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) p.set('tz', tz);
  } catch {
    // no Intl time zone support
  }
  p.set('tz_offset', String(-new Date().getTimezoneOffset()));
  for (const [k, v] of Object.entries(extra)) set(k, v);
  return p.toString();
}

function historyPageQuery(f: HistoryFilters, page: HistoryPageParams): string {
  return historyQuery(f, {
    limit: page.limit ?? 50,
    offset: page.offset,
    sort: page.sort,
    order: page.order,
    plays_only: page.plays_only ? 'true' : undefined,
    as_of: page.as_of,
    item_state: page.item_state ? 'true' : undefined,
  });
}

export interface ActiveStream {
  session_id: string;
  user_id: string;
  username: string;
  display_name?: string;
  avatar_url?: string;
  avatar_icon?: string;
  item_id: string;
  item_title: string;
  mode: string;
  hw_accel?: string;
  target_video_codec?: string;
  hdr_preserved?: boolean;
  client_name: string;
  client_ip: string;
  started_at: string;
  last_seen_at: string;
  /** Latest position the client reported; 0 until its first report (see start_position_ms). */
  position_ms: number;
  /** The player's last reported state; position_ms is frozen while paused. */
  paused: boolean;
  start_position_ms?: number;
  duration_ms?: number;
  video_codec?: string;
  video_width?: number;
  video_height?: number;
  video_hdr?: string;
  dv_profile?: number;
  /** Source bitrate in bits per second. */
  bitrate?: number;
  max_bitrate?: number;
  max_height?: number;
  audio_codec?: string;
  audio_channels?: number;
  audio_language?: string;
  /** True when the audio is passed through rather than re-encoded. */
  audio_copy?: boolean;
  /** Session comes from outside the local network. */
  remote?: boolean;
  /** What lowered this session's quality; absent when it plays the source as is. */
  limited_by?: PlaybackLimitReason;
}

/** An account that still exists, named in the audit log. */
export interface AuditPerson {
  id: string;
  username: string;
  display_name: string;
}

export interface AuditEvent {
  id: number;
  event_type: string;
  actor_id?: string;
  client_ip: string;
  detail: string;
  created_at: string;
  /** Who did it. Absent when nobody was signed in, or when the account is gone. */
  actor?: AuditPerson;
  /** The account it was done to. */
  target?: AuditPerson;
  /** The library item it is about, while it is still in the library. */
  item?: {
    id: string;
    title: string;
    series_title?: string;
    season_number?: number;
    episode_number?: number;
    absolute_episode_number?: number;
  };
}

export interface SeriesSummary {
  library_id: string;
  library_kind?: Library['kind'];
  title: string;
  original_title?: string;
  year?: number;
  rating?: number;
  /** TMDB vote count behind `rating`; omitted when unknown. Gates the TMDB rating fallback. */
  rating_votes?: number;
  external_ratings?: ExternalRatings;
  content_rating?: string;
  genres?: string[];
  overview?: string;
  video_width?: number;
  video_height?: number;
  video_hdr?: string;
  season_count: number;
  episode_count: number;
  dual_audio?: boolean;
  poster_url?: string;
  backdrop_url?: string;
  latest_added_at: string;
  /** Relevance when listed for a search (`q`): higher is better, comparable with item results of the same query. */
  search_score?: number;
}

/**
 * One Recently Added card (`GET /api/v1/libraries/{id}/recent`): a single item (a movie, other
 * video, or an episode added on its own), or a series whose latest batch (episodes added within
 * 24 h of each other) has two or more episodes.
 */
export type RecentlyAddedEntry =
  | { type: 'item'; added_at: string; watched?: boolean; item: MediaItemSummary }
  | {
      type: 'series';
      added_at: string;
      watched?: boolean;
      series: SeriesSummary;
      new_episode_count: number;
      latest_episode: MediaItemSummary;
    };

export interface SeriesEpisode {
  item: MediaItemSummary;
  progress?: PlaybackProgress;
}

export interface SeriesSeason {
  season_number: number;
  episodes: SeriesEpisode[];
}

export interface SeriesDetail {
  library_id: string;
  library_kind?: Library['kind'];
  representative_item_id?: string;
  title: string;
  original_title?: string;
  overview?: string;
  tagline?: string;
  year?: number;
  rating?: number;
  /** TMDB vote count behind `rating`; omitted when unknown. Gates the TMDB rating fallback. */
  rating_votes?: number;
  external_ratings?: ExternalRatings;
  content_rating?: string;
  genres: string[];
  studios: string[];
  cast: CreditPerson[];
  tmdb_id?: string;
  imdb_id?: string;
  /** Series fields an admin edited and locked; their values replace the episode-derived ones. */
  locked_fields?: SeriesLockableField[];
  dual_audio?: boolean;
  poster_url?: string;
  backdrop_url?: string;
  season_count: number;
  episode_count: number;
  watched_count?: number;
  in_watchlist?: boolean;
  is_favorite?: boolean;
  next_up?: MediaItemSummary;
  seasons: SeriesSeason[];
}

/** Item metadata fields `PATCH /api/v1/items/{id}/metadata` can edit and lock. */
export const ITEM_LOCKABLE_FIELDS = [
  'title',
  'sort_title',
  'original_title',
  'year',
  'overview',
  'tagline',
  'rating',
  'content_rating',
  'release_date',
  'genres',
  'studios',
  'directors',
  'writers',
  'cast',
  'edition',
] as const;
/** Image locks: set and cleared only through the images endpoints (Edit Images). */
export type ImageLockField = 'poster' | 'backdrop';
/** Fields the metadata editor edits (everything lockable except the image locks). */
export type ItemEditableField = (typeof ITEM_LOCKABLE_FIELDS)[number];
export type ItemLockableField = ItemEditableField | ImageLockField;

/** Series fields `PATCH /api/v1/series/metadata` can edit and lock. */
export const SERIES_LOCKABLE_FIELDS = [
  'title',
  'original_title',
  'year',
  'overview',
  'tagline',
  'rating',
  'content_rating',
  'genres',
  'studios',
  'cast',
] as const;
export type SeriesEditableField = (typeof SERIES_LOCKABLE_FIELDS)[number];
export type SeriesLockableField = SeriesEditableField | ImageLockField;

/** Appends a cache-busting `v` parameter (artwork URLs may already carry `?v=`). */
export function withCacheBust(url: string, bust: number | string | undefined): string {
  if (!url || !bust) return url;
  return `${url}${url.includes('?') ? '&' : '?'}b=${bust}`;
}

/** True for the locks only Edit Images sets. */
export function isImageLock(field: string): field is ImageLockField {
  return field === 'poster' || field === 'backdrop';
}

/** One cast member in a metadata edit; headshots are kept for unchanged names. */
export interface CastEdit {
  name: string;
  role?: string;
}

/** A poster or backdrop TMDB offers for a title. */
export interface ImageCandidate {
  kind: ImageLockField;
  file_path: string;
  width: number;
  height: number;
  /** Language of any text in the image; empty for textless art. */
  language?: string;
  vote_average: number;
  vote_count: number;
  preview_url: string;
}

export interface ImageOptions {
  configured: boolean;
  media_type: 'movie' | 'tv';
  tmdb_id?: string;
  candidates: ImageCandidate[];
}

export interface SeriesImagesResult {
  library_id: string;
  title: string;
  poster_url?: string;
  backdrop_url?: string;
  locked_fields: SeriesLockableField[];
}

/**
 * An item metadata edit. Omitted fields are untouched; `year: 0` clears the year and an empty
 * `release_date` clears it. Edited fields are locked unless `locked_fields` is sent, which then
 * replaces the lock list exactly (`[]` unlocks everything).
 */
export interface ItemMetadataEdit {
  title?: string;
  sort_title?: string;
  original_title?: string;
  year?: number;
  overview?: string;
  tagline?: string;
  rating?: number;
  content_rating?: string;
  release_date?: string;
  genres?: string[];
  studios?: string[];
  directors?: string[];
  writers?: string[];
  cast?: CastEdit[];
  edition?: string;
  /** Replaces the lock list (image locks are kept as they are). */
  locked_fields?: ItemLockableField[];
}

/**
 * A series metadata edit, addressed by the series' current `library_id` + `title`. `new_title`
 * renames it (409 when another series uses that title or one too close to it). Unlocking the
 * title renames the series back to its pre-lock title.
 */
export interface SeriesMetadataEdit {
  library_id: string;
  title: string;
  new_title?: string;
  original_title?: string;
  year?: number;
  overview?: string;
  tagline?: string;
  rating?: number;
  content_rating?: string;
  genres?: string[];
  studios?: string[];
  cast?: CastEdit[];
  /** Replaces the lock list (image locks are kept as they are). */
  locked_fields?: SeriesLockableField[];
}

export interface SimilarMediaResponse {
  items: MediaItemSummary[];
  series: SeriesSummary[];
}

export interface MetadataSearchResult {
  tmdb_id: string;
  kind: 'movie' | 'tv';
  title: string;
  original_title?: string;
  year?: number;
  overview?: string;
  poster_url?: string;
  rating?: number;
}

export type RequestStatus =
  | 'pending'
  | 'approved'
  | 'processing'
  | 'available'
  | 'declined'
  | 'failed';

export interface DiscoverItem {
  media_type: 'movie' | 'tv';
  tmdb_id: number;
  title: string;
  original_title?: string;
  year?: number;
  overview?: string;
  poster_url?: string;
  backdrop_url?: string;
  /** TMDB score (0–10). */
  rating?: number;
  /** TMDB vote count behind `rating`; omitted when unknown. Gates the TMDB rating fallback. */
  rating_votes?: number;
  /** Same shape as library items' ratings; absent when the server has none for the title. */
  external_ratings?: ExternalRatings;
  is_anime: boolean;
  in_library: boolean;
  library_item_id?: string;
  library_id?: string;
  library_series_title?: string;
  request_id?: string;
  request_status?: '' | RequestStatus;
}

export type DiscoverSort = 'popularity' | 'rating' | 'newest' | 'upcoming';

export interface DiscoverRequestFilter {
  sort?: DiscoverSort;
  genre?: number;
  year?: number;
  date_from?: string;
  date_to?: string;
  min_rating?: number;
  language?: string;
}

export interface DiscoverResponse {
  page: number;
  total_pages: number;
  results: DiscoverItem[];
  /**
   * The page to request next. When the server filters by a non-TMDB rating source it may read
   * several TMDB pages into one response, so this can be more than `page + 1`. Absent at the end
   * (and on older servers, where `page + 1` applies).
   */
  next_page?: number;
  /** Whether `next_page` exists. Absent on older servers (`page < total_pages` applies). */
  has_more?: boolean;
}

export interface MediaRequest {
  id: string;
  user_id: string;
  username: string;
  display_name: string;
  media_type: 'movie' | 'tv';
  is_anime: boolean;
  tmdb_id: number;
  tvdb_id?: number;
  title: string;
  original_title?: string;
  year?: number;
  overview?: string;
  poster_url?: string;
  backdrop_url?: string;
  status: RequestStatus;
  status_note?: string;
  external_service?: string;
  external_id?: number;
  reviewed_by?: string;
  reviewed_by_name?: string;
  reviewed_at?: string;
  created_at: string;
  updated_at: string;
  /** Set when the title is in a library this person can open, named as on `DiscoverItem`. */
  library_item_id?: string;
  library_id?: string;
  library_series_title?: string;
  /** On its way to Radarr or Sonarr this moment; `status` is still the one from before. */
  sending?: boolean;
}

export interface MediaRequestsResponse {
  requests: MediaRequest[];
  pending_count: number;
  /** Requests in scope by stored status, whatever the group filter. */
  counts?: Partial<Record<RequestStatus, number>>;
  has_more?: boolean;
}

export interface ArrInstanceConfig {
  enabled: boolean;
  url: string;
  api_key: string;
  has_api_key?: boolean;
  quality_profile_id: number;
  root_folder: string;
  anime_quality_profile_id?: number;
  anime_root_folder?: string;
  minimum_availability?: string;
  series_type?: string;
  season_folder?: boolean;
  search_on_add: boolean;
}

export interface RequestsConfig {
  enabled: boolean;
  tmdb_configured?: boolean;
  radarr: ArrInstanceConfig;
  radarr_anime: ArrInstanceConfig;
  sonarr: ArrInstanceConfig;
  sonarr_anime: ArrInstanceConfig;
}

export interface ArrTestResponse {
  ok: boolean;
  app_name?: string;
  version?: string;
  error?: string;
  quality_profiles?: { id: number; name: string }[];
  root_folders?: { path: string; free_space?: number }[];
}

export class ApiError extends Error {
  status: number;
  totpRequired: boolean;
  profileAuthError?: ProfileAuthError;
  /** First-run setup was refused because the one-time setup code is missing. */
  setupTokenRequired: boolean;
  /** Parsed HTTP Retry-After duration in seconds, when present (e.g. 429 / 503). */
  retryAfterSeconds?: number;
  constructor(
    status: number,
    message: string,
    totpRequired = false,
    profileAuthError?: ProfileAuthError,
    setupTokenRequired = false,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.status = status;
    this.totpRequired = totpRequired;
    this.profileAuthError = profileAuthError;
    this.setupTokenRequired = setupTokenRequired;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 204) {
    resetUnauthorizedNotice();
    return undefined as T;
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    let msg =
      typeof data === 'object' && data !== null && 'detail' in data && typeof (data as { detail: unknown }).detail === 'string'
        ? (data as { detail: string }).detail
        : typeof data === 'object' && data !== null && 'title' in data && typeof (data as { title: unknown }).title === 'string'
          ? (data as { title: string }).title
          : `Request failed (${res.status})`;
    if (
      typeof data === 'object' &&
      data !== null &&
      'errors' in data &&
      Array.isArray((data as { errors: unknown }).errors)
    ) {
      const details = (data as { errors: { location?: string; message?: string }[] }).errors
        .map((e) => (e.location ? `${e.location}: ${e.message ?? ''}` : e.message ?? ''))
        .filter(Boolean);
      if (details.length > 0) {
        msg = `${msg} (${details.join('; ')})`;
      }
    }
    const totpRequired = res.headers.get('X-Lune-TOTP-Required') === 'true';
    const profileAuthError = (res.headers.get('X-Lune-Profile-Auth-Error') || undefined) as ProfileAuthError | undefined;
    const setupTokenRequired = res.headers.get('X-Lune-Setup-Token-Required') === 'true';
    const retryAfterSeconds = parseRetryAfterSeconds(res.headers.get('Retry-After'));
    if (isSessionExpiredUnauthorized(path, res.status, res.headers, msg)) {
      notifyUnauthorized();
    }
    throw new ApiError(res.status, msg, totpRequired, profileAuthError, setupTokenRequired, retryAfterSeconds);
  }
  const pathname = path.split('?')[0];
  if (pathname !== '/api/v1/system/info' && pathname !== '/healthz') {
    resetUnauthorizedNotice();
  }
  return data as T;
}

export const api = {
  getSystemInfo: () => request<SystemInfo>('/api/v1/system/info'),
  getHealth: () => request<HealthStatus>('/healthz'),

  setup: (body: { username: string; display_name?: string; password: string; setup_token?: string }) =>
    request<{ user: User }>('/api/v1/setup', { method: 'POST', body: JSON.stringify(body) }),

  login: (body: { username: string; password: string; totp_code?: string }) =>
    request<{ user: User }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ ...body, client_kind: 'web', client_name: 'Lune Web' }),
    }),

  logout: () => request<{ revoked: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  getMe: () => request<{ user: User; session: SessionInfo }>('/api/v1/auth/me'),
  getUserProfile: () => request<UserProfile>('/api/v1/users/me'),
  updateUserProfile: (body: {
    display_name?: string;
    avatar_icon?: string;
    preferences?: UserPreferences;
    /** Refuse (409) unless this is still who is signed in. */
    for_user_id?: string;
  }) => request<UserProfile>('/api/v1/users/me', { method: 'PATCH', body: JSON.stringify(body) }),
  changePassword: (body: { current_password: string; new_password: string }) =>
    request<{ changed: boolean }>('/api/v1/users/me/password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  setOwnPIN: (body: { pin: string; current_password?: string; current_pin?: string }) =>
    request<{ has_pin: boolean }>('/api/v1/users/me/pin', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  uploadAvatar: (file: File) =>
    request<UserProfile>('/api/v1/users/me/avatar', {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    }),
  deleteAvatar: () => request<UserProfile>('/api/v1/users/me/avatar', { method: 'DELETE' }),
  listProfiles: () => request<{ profiles: ProfileSummary[] }>('/api/v1/profiles'),
  createProfile: (body: CreateProfileRequest) =>
    request<ProfileSummary>('/api/v1/profiles', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateProfile: (id: string, body: UpdateProfileRequest) =>
    request<ProfileSummary>(`/api/v1/profiles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteProfile: (id: string) =>
    request<void>(`/api/v1/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  uploadProfileAvatar: (profileId: string, file: File) =>
    request<ProfileSummary>(`/api/v1/profiles/${encodeURIComponent(profileId)}/avatar`, {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    }),
  deleteProfileAvatar: (profileId: string) =>
    request<ProfileSummary>(`/api/v1/profiles/${encodeURIComponent(profileId)}/avatar`, {
      method: 'DELETE',
    }),
  switchProfile: (body: {
    profile_id: string;
    pin?: string;
    /** Household owner's password, when switch_requires is owner_password. */
    password?: string;
    client_kind?: 'web' | 'app';
    client_name?: string;
  }) =>
    request<{ user: User }>('/api/v1/profiles/switch', {
      method: 'POST',
      body: JSON.stringify({ client_kind: 'web', client_name: 'Lune Web', ...body }),
    }),
  beginTOTPSetup: () =>
    request<TOTPSetupResponse>('/api/v1/users/me/totp/setup', { method: 'POST' }),
  enableTOTP: (body: { password: string; code: string }) =>
    request<TOTPEnableResponse>('/api/v1/users/me/totp/enable', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  disableTOTP: (body: { password: string; code: string }) =>
    request<{ enabled: boolean }>('/api/v1/users/me/totp/disable', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeOtherSessions: () =>
    request<{ revoked_count: number }>('/api/v1/auth/sessions/revoke-others', { method: 'POST' }),

  approveDevice: (user_code: string) =>
    request<{ approved: boolean }>('/api/v1/auth/device/approve', {
      method: 'POST',
      body: JSON.stringify({ user_code }),
    }),
  lookupDevice: (user_code: string) =>
    request<PendingDevice>('/api/v1/auth/device/lookup', {
      method: 'POST',
      body: JSON.stringify({ user_code }),
    }),
  denyDevice: (user_code: string) =>
    request<{ denied: boolean }>('/api/v1/auth/device/deny', {
      method: 'POST',
      body: JSON.stringify({ user_code }),
    }),

  inspectInvite: (token: string) =>
    request<InviteInspect>(`/api/v1/invites/${encodeURIComponent(token)}`),
  acceptInvite: (
    token: string,
    body: { username: string; display_name?: string; password: string },
  ) =>
    request<{ user: User }>(`/api/v1/invites/${encodeURIComponent(token)}/accept`, {
      method: 'POST',
      body: JSON.stringify({ ...body, client_kind: 'web', client_name: 'Lune Web' }),
    }),

  listLibraries: (signal?: AbortSignal) =>
    request<{ libraries: Library[] }>('/api/v1/libraries', signal ? { signal } : undefined),
  createLibrary: (body: CreateLibraryPayload) =>
    request<Library>('/api/v1/libraries', { method: 'POST', body: JSON.stringify(body) }),
  updateLibrary: (id: string, body: UpdateLibraryPayload) =>
    request<Library>(`/api/v1/libraries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  listMediaFolders: (path?: string, signal?: AbortSignal) =>
    request<MediaFolderListing>(
      `/api/v1/admin/media-folders${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      signal ? { signal } : undefined,
    ),
  deleteLibrary: (id: string) => request<void>(`/api/v1/libraries/${id}`, { method: 'DELETE' }),
  scanLibrary: (id: string, sync = false, force = false, path?: string) => {
    const qs = new URLSearchParams();
    if (sync) qs.set('sync', 'true');
    if (force) qs.set('force', 'true');
    if (path && path.trim()) qs.set('path', path.trim());
    const qStr = qs.toString();
    return request<ScanStatus>(`/api/v1/libraries/${id}/scan${qStr ? `?${qStr}` : ''}`, { method: 'POST' });
  },
  getLibraryFacets: (libraryId: string, signal?: AbortSignal) =>
    request<LibraryFacets>(
      `/api/v1/libraries/${encodeURIComponent(libraryId)}/facets`,
      signal ? { signal } : undefined,
    ),

  listItems: (
    params?: LibraryFilters & {
      library_id?: string;
      kind?: string;
      q?: string;
      person?: string;
      studio?: string;
      sort?: SortOption;
      limit?: number;
      offset?: number;
      /** Leaves out episodes, which `listSeries` lists by series. */
      standalone?: boolean;
      /** Also returns `letters` for the whole list, when it is sorted by title. */
      letters?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params?.library_id) qs.set('library_id', params.library_id);
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.q) qs.set('q', params.q);
    if (params?.genre) qs.set('genre', params.genre);
    if (params?.person) qs.set('person', params.person);
    if (params?.studio) qs.set('studio', params.studio);
    if (params?.content_rating) qs.set('content_rating', params.content_rating);
    if (params?.min_rating) qs.set('min_rating', String(params.min_rating));
    if (params?.year) qs.set('year', String(params.year));
    if (params?.decade) qs.set('decade', String(params.decade));
    if (params?.resolution) qs.set('resolution', params.resolution);
    if (params?.hdr) qs.set('hdr', 'true');
    if (params?.dual_audio) qs.set('dual_audio', 'true');
    if (params?.watched) qs.set('watched', params.watched);
    if (params?.favorite) qs.set('favorite', 'true');
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    if (params?.standalone) qs.set('standalone', 'true');
    if (params?.letters) qs.set('letters', 'true');
    const qStr = qs.toString();
    return request<{ items: MediaItemSummary[]; total: number; limit?: number; offset?: number; letters?: TitleLetter[] }>(
      `/api/v1/items${qStr ? `?${qStr}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  getItem: (id: string, signal?: AbortSignal) =>
    request<MediaItemDetail>(`/api/v1/items/${id}`, signal ? { signal } : undefined),
  getSimilarItems: (id: string, limit = 12, signal?: AbortSignal) =>
    request<SimilarMediaResponse>(
      `/api/v1/items/${id}/similar?limit=${limit}`,
      signal ? { signal } : undefined,
    ),
  createDirectLink: (id: string) =>
    request<DirectLink>(`/api/v1/items/${id}/direct-link`, { method: 'POST' }),
  searchMetadata: (params: { kind: 'movie' | 'tv'; q: string; year?: number }) => {
    const qs = new URLSearchParams({ kind: params.kind, q: params.q });
    if (params.year) qs.set('year', String(params.year));
    return request<{ configured: boolean; results: MetadataSearchResult[] }>(
      `/api/v1/metadata/search?${qs.toString()}`,
    );
  },
  refreshItem: (id: string, body?: { title?: string; year?: number; tmdb_id?: string }) =>
    request<MediaItemDetail>(`/api/v1/items/${id}/refresh`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  updateItemMetadata: (id: string, body: ItemMetadataEdit) =>
    request<MediaItemDetail>(`/api/v1/items/${id}/metadata`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  listItemImages: (id: string) => request<ImageOptions>(`/api/v1/items/${id}/images`),
  chooseItemImage: (id: string, kind: ImageLockField, tmdbPath: string) =>
    request<MediaItemDetail>(`/api/v1/items/${id}/images/${kind}`, {
      method: 'PUT',
      body: JSON.stringify({ tmdb_path: tmdbPath }),
    }),
  uploadItemImage: (id: string, kind: ImageLockField, file: File) =>
    request<MediaItemDetail>(`/api/v1/items/${id}/images/${kind}/upload`, {
      method: 'PUT',
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    }),
  resetItemImage: (id: string, kind: ImageLockField) =>
    request<MediaItemDetail>(`/api/v1/items/${id}/images/${kind}`, { method: 'DELETE' }),
  uploadItemSubtitle: (
    id: string,
    file: File,
    opts: { language?: string; forced?: boolean; sdh?: boolean },
  ) => {
    const q = new URLSearchParams();
    q.set('filename', file.name);
    if (opts.language) q.set('language', opts.language);
    if (opts.forced) q.set('forced', 'true');
    if (opts.sdh) q.set('sdh', 'true');
    return request<ItemSubtitlesMutation>(`/api/v1/items/${encodeURIComponent(id)}/subtitles/upload?${q.toString()}`, {
      method: 'POST',
      body: file,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
  },
  /** With `fileName`, the server refuses if a different file is at that index now. */
  deleteItemSubtitle: (id: string, index: number, fileName?: string) =>
    request<ItemSubtitlesMutation>(
      `/api/v1/items/${encodeURIComponent(id)}/subtitles/${index}${fileName ? `?file_name=${encodeURIComponent(fileName)}` : ''}`,
      { method: 'DELETE' },
    ),
  getSeriesTrackPreference: (libraryId: string, title: string, signal?: AbortSignal) => {
    const q = new URLSearchParams({ library_id: libraryId, title });
    return request<SeriesTrackPreference>(
      `/api/v1/series/track-preferences?${q.toString()}`,
      signal ? { signal } : undefined,
    );
  },
  setSeriesTrackPreference: (body: UpdateSeriesTrackPreferenceInput) =>
    request<SeriesTrackPreference>('/api/v1/series/track-preferences', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  clearSeriesTrackPreference: (libraryId: string, title: string) => {
    const q = new URLSearchParams({ library_id: libraryId, title });
    return request<void>(`/api/v1/series/track-preferences?${q.toString()}`, {
      method: 'DELETE',
    });
  },
  getNextEpisode: (id: string) => request<{ next_item?: MediaItemSummary }>(`/api/v1/items/${id}/next`),
  listWatchlist: (limit = 100, signal?: AbortSignal) =>
    request<{ items: MediaItemSummary[]; total: number }>(
      `/api/v1/users/me/watchlist?limit=${limit}`,
      signal ? { signal } : undefined,
    ),
  addToWatchlist: (id: string) =>
    request<{ item_id: string; in_watchlist?: boolean }>(`/api/v1/users/me/watchlist/${id}`, {
      method: 'PUT',
    }),
  removeFromWatchlist: (id: string) =>
    request<void>(`/api/v1/users/me/watchlist/${id}`, { method: 'DELETE' }),
  listFavorites: (limit = 100, signal?: AbortSignal) =>
    request<{ items: MediaItemSummary[]; total: number }>(
      `/api/v1/users/me/favorites?limit=${limit}`,
      signal ? { signal } : undefined,
    ),
  addToFavorites: (id: string) =>
    request<{ item_id: string; is_favorite?: boolean }>(`/api/v1/users/me/favorites/${id}`, {
      method: 'PUT',
    }),
  removeFromFavorites: (id: string) =>
    request<void>(`/api/v1/users/me/favorites/${id}`, { method: 'DELETE' }),

  listSeries: (
    params?: LibraryFilters & {
      library_id?: string;
      q?: string;
      person?: string;
      studio?: string;
      sort?: SortOption;
      /** Also returns `letters`, when the list is sorted by title. */
      letters?: boolean;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params?.library_id) qs.set('library_id', params.library_id);
    if (params?.q) qs.set('q', params.q);
    if (params?.genre) qs.set('genre', params.genre);
    if (params?.person) qs.set('person', params.person);
    if (params?.studio) qs.set('studio', params.studio);
    if (params?.content_rating) qs.set('content_rating', params.content_rating);
    if (params?.min_rating) qs.set('min_rating', String(params.min_rating));
    if (params?.year) qs.set('year', String(params.year));
    if (params?.decade) qs.set('decade', String(params.decade));
    if (params?.resolution) qs.set('resolution', params.resolution);
    if (params?.hdr) qs.set('hdr', 'true');
    if (params?.dual_audio) qs.set('dual_audio', 'true');
    if (params?.watched) qs.set('watched', params.watched);
    if (params?.favorite) qs.set('favorite', 'true');
    if (params?.sort) qs.set('sort', params.sort);
    if (params?.letters) qs.set('letters', 'true');
    const qStr = qs.toString();
    return request<{ series: SeriesSummary[]; letters?: TitleLetter[] }>(
      `/api/v1/series${qStr ? `?${qStr}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  getSeriesDetail: (libraryId: string, title: string, signal?: AbortSignal) => {
    const qs = new URLSearchParams({ library_id: libraryId, title });
    return request<SeriesDetail>(
      `/api/v1/series/detail?${qs.toString()}`,
      signal ? { signal } : undefined,
    );
  },
  setSeriesWatched: (body: {
    library_id: string;
    title: string;
    season_number?: number;
    completed: boolean;
  }) =>
    request<{ updated: number }>('/api/v1/series/watched', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  refreshSeries: (body: {
    library_id: string;
    title: string;
    override_title?: string;
    override_year?: number;
    tmdb_id?: string;
  }) =>
    request<{ updated: number; title?: string }>('/api/v1/series/refresh', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSeriesMetadata: (body: SeriesMetadataEdit) =>
    request<{ library_id: string; title: string; locked_fields: SeriesLockableField[] }>(
      '/api/v1/series/metadata',
      { method: 'PATCH', body: JSON.stringify(body) },
    ),

  listSeriesImages: (libraryId: string, title: string) =>
    request<ImageOptions>(
      `/api/v1/series/images?${new URLSearchParams({ library_id: libraryId, title }).toString()}`,
    ),
  chooseSeriesImage: (libraryId: string, title: string, kind: ImageLockField, tmdbPath: string) =>
    request<SeriesImagesResult>(`/api/v1/series/images/${kind}`, {
      method: 'PUT',
      body: JSON.stringify({ library_id: libraryId, title, tmdb_path: tmdbPath }),
    }),
  uploadSeriesImage: (libraryId: string, title: string, kind: ImageLockField, file: File) =>
    request<SeriesImagesResult>(
      `/api/v1/series/images/${kind}/upload?${new URLSearchParams({ library_id: libraryId, title }).toString()}`,
      { method: 'PUT', body: file, headers: { 'Content-Type': file.type || 'application/octet-stream' } },
    ),
  resetSeriesImage: (libraryId: string, title: string, kind: ImageLockField) =>
    request<SeriesImagesResult>(
      `/api/v1/series/images/${kind}?${new URLSearchParams({ library_id: libraryId, title }).toString()}`,
      { method: 'DELETE' },
    ),

  negotiatePlayback: (id: string, opts?: PlaybackOptions) => {
    const caps = detectBrowserCapabilities();
    return request<PlaybackPlan>(`/api/v1/items/${id}/playback`, {
      method: 'POST',
      body: JSON.stringify({ ...caps, ...opts, client_name: 'Lune Web' }),
    });
  },
  updateProgress: (id: string, position_ms: number, completed?: boolean, session_id?: string, paused?: boolean) =>
    request<PlaybackProgress>(`/api/v1/items/${id}/progress`, {
      method: 'PUT',
      body: JSON.stringify({
        position_ms,
        ...(completed !== undefined ? { completed } : {}),
        ...(session_id ? { session_id } : {}),
        ...(paused ? { paused } : {}),
      }),
    }),
  // keepalive: Home sends this as the page is hidden or unloaded when an Undo window is still open.
  clearProgress: (id: string) =>
    request<void>(`/api/v1/items/${id}/progress`, { method: 'DELETE', keepalive: true }),
  // Hides the episode's series from Next Up until one of its episodes is played again. keepalive as above.
  hideNextUp: (id: string) =>
    request<void>(`/api/v1/playback/next-up/${id}`, { method: 'DELETE', keepalive: true }),
  getContinueWatching: (signal?: AbortSignal) =>
    request<{ items: ContinueWatchingItem[] }>(
      '/api/v1/playback/continue',
      signal ? { signal } : undefined,
    ),
  listRecentlyAdded: (libraryId: string, limit = 20, signal?: AbortSignal) =>
    request<{ items: RecentlyAddedEntry[] }>(
      `/api/v1/libraries/${encodeURIComponent(libraryId)}/recent?limit=${limit}`,
      signal ? { signal } : undefined,
    ),
  getNextUp: (limit = 20, signal?: AbortSignal) =>
    request<NextUpResponse>(
      `/api/v1/playback/next-up?limit=${limit}`,
      signal ? { signal } : undefined,
    ),
  stopPlaybackSession: (sessionId: string) =>
    request<void>(`/api/v1/playback/sessions/${sessionId}`, {
      method: 'DELETE',
      keepalive: true,
    }),

  getTogetherOverview: () => request<TogetherOverview>('/api/v1/together'),
  createTogetherRoom: (body: {
    item_id: string;
    start_position_ms?: number;
    control_mode?: TogetherControlMode;
    wait_for_all?: boolean;
  }) => request<TogetherRoomResponse>('/api/v1/together', { method: 'POST', body: JSON.stringify(body) }),
  joinTogetherRoom: (code: string) =>
    request<TogetherRoomResponse>('/api/v1/together/join', { method: 'POST', body: JSON.stringify({ code }) }),
  getTogetherRoom: (roomId: string) => request<TogetherRoomResponse>(`/api/v1/together/${encodeURIComponent(roomId)}`),
  updateTogetherRoom: (
    roomId: string,
    body: { control_mode?: TogetherControlMode; wait_for_all?: boolean; locked?: boolean },
  ) =>
    request<TogetherRoom>(`/api/v1/together/${encodeURIComponent(roomId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  controlTogetherRoom: (
    roomId: string,
    body: { action: TogetherControlAction; position_ms?: number; item_id?: string; base_seq?: number },
  ) =>
    request<TogetherRoom>(`/api/v1/together/${encodeURIComponent(roomId)}/control`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  togetherHeartbeat: (
    roomId: string,
    body: { status: 'loading' | 'ready' | 'buffering'; position_ms: number; epoch: number; playback_failed?: boolean },
  ) =>
    request<TogetherHeartbeatAck>(`/api/v1/together/${encodeURIComponent(roomId)}/heartbeat`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  inviteToTogetherRoom: (
    roomId: string,
    body: { usernames?: string[]; user_ids?: string[]; group_ids?: string[] },
  ) =>
    request<{ results: TogetherInviteResult[] }>(`/api/v1/together/${encodeURIComponent(roomId)}/invites`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  acceptTogetherInvite: (roomId: string) =>
    request<TogetherRoomResponse>(`/api/v1/together/invites/${encodeURIComponent(roomId)}/accept`, { method: 'POST' }),
  declineTogetherInvite: (roomId: string) =>
    request<void>(`/api/v1/together/invites/${encodeURIComponent(roomId)}`, { method: 'DELETE' }),
  getTogetherPeople: () => request<TogetherPeople>('/api/v1/together/people'),
  /** Adds someone as a favourite by their exact username (404 when there's no such person). */
  addTogetherPerson: (username: string) =>
    request<TogetherPerson>('/api/v1/together/people', { method: 'POST', body: JSON.stringify({ username }) }),
  setTogetherFavourite: (userId: string, favourite: boolean) =>
    request<void>(`/api/v1/together/people/${encodeURIComponent(userId)}`, {
      method: 'PUT',
      body: JSON.stringify({ favourite }),
    }),
  createTogetherGroup: (name: string, memberIds: string[]) =>
    request<TogetherGroup>('/api/v1/together/groups', {
      method: 'POST',
      body: JSON.stringify({ name, member_ids: memberIds }),
    }),
  updateTogetherGroup: (groupId: string, body: { name?: string; member_ids?: string[] }) =>
    request<TogetherGroup>(`/api/v1/together/groups/${encodeURIComponent(groupId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteTogetherGroup: (groupId: string) =>
    request<void>(`/api/v1/together/groups/${encodeURIComponent(groupId)}`, { method: 'DELETE' }),
  setTogetherInvitePolicy: (policy: TogetherInvitePolicy, forUserId?: string) =>
    request<void>('/api/v1/together/settings', {
      method: 'PUT',
      body: JSON.stringify({ invite_policy: policy, for_user_id: forUserId }),
    }),
  /** Leave with `memberId` "me", or (as host) remove another member. */
  removeTogetherMember: (roomId: string, memberId: string) =>
    request<void>(`/api/v1/together/${encodeURIComponent(roomId)}/members/${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
      keepalive: true,
    }),

  listPlaybackHistory: (f: HistoryFilters, page: HistoryPageParams = {}) =>
    request<HistoryPage>(`/api/v1/playback/history?${historyPageQuery(f, page)}`),
  getPlaybackStats: (f: HistoryFilters) => request<PlaybackStats>(`/api/v1/playback/stats?${historyQuery(f)}`),
  getPlaybackHistoryOptions: () => request<HistoryOptions>('/api/v1/playback/history/options'),
  adminListPlaybackHistory: (f: HistoryFilters, page: HistoryPageParams = {}) =>
    request<HistoryPage>(`/api/v1/admin/playback/history?${historyPageQuery(f, page)}`),
  adminGetPlaybackStats: (f: HistoryFilters) => request<PlaybackStats>(`/api/v1/admin/playback/stats?${historyQuery(f)}`),
  adminGetPlaybackHistoryOptions: () => request<HistoryOptions>('/api/v1/admin/playback/history/options'),
  listActiveStreams: () =>
    request<{ streams: ActiveStream[]; transcoding_enabled?: boolean }>('/api/v1/admin/streams'),
  listAuditEvents: (limit = 100) => request<{ events: AuditEvent[] }>(`/api/v1/admin/audit?limit=${limit}`),
  getDismissedAlerts: () => request<{ dismissed_ids: string[] }>('/api/v1/admin/alerts/dismissed'),
  dismissAlerts: (ids: string[]) =>
    request<{ dismissed_ids: string[] }>('/api/v1/admin/alerts/dismiss', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  listUsers: () => request<{ users: AdminUser[] }>('/api/v1/admin/users'),
  createUser: (body: {
    username: string;
    display_name?: string;
    password: string;
    role: 'admin' | 'member';
    all_libraries?: boolean;
    library_ids?: string[];
    totp_required?: boolean;
    max_content_rating?: string;
    is_kids?: boolean;
    household_visible?: boolean;
    pin?: string;
  }) => request<AdminUser>('/api/v1/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (
    id: string,
    body: {
      display_name?: string;
      avatar_icon?: string;
      role?: 'admin' | 'member';
      disabled?: boolean;
      password?: string;
      all_libraries?: boolean;
      library_ids?: string[];
      can_request?: boolean;
      auto_approve_requests?: boolean;
      totp_required?: boolean;
      max_content_rating?: string;
      is_kids?: boolean;
      household_visible?: boolean;
      pin?: string;
      remote_max_bitrate?: number;
    },
  ) => request<AdminUser>(`/api/v1/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteUser: (id: string) => request<void>(`/api/v1/admin/users/${id}`, { method: 'DELETE' }),
  listUserSessions: (id: string) =>
    request<{ sessions: SessionInfo[] }>(`/api/v1/admin/users/${id}/sessions`),
  revokeUserSessions: (id: string) =>
    request<{ revoked_count: number }>(`/api/v1/admin/users/${id}/sessions`, { method: 'DELETE' }),

  listInvites: () => request<{ invites: Invite[] }>('/api/v1/admin/invites'),
  createInvite: (body: {
    label?: string;
    role?: 'admin' | 'member';
    all_libraries?: boolean;
    library_ids?: string[];
    require_totp?: boolean;
    max_uses?: number;
    expires_in_hours?: number;
  }) =>
    request<CreateInviteResponse>('/api/v1/admin/invites', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeInvite: (id: string) => request<void>(`/api/v1/admin/invites/${id}`, { method: 'DELETE' }),
  clearInactiveInvites: () =>
    request<{ deleted: number }>('/api/v1/admin/invites', { method: 'DELETE' }),

  discoverRequests: (
    params: DiscoverRequestFilter & {
      /** `mixed` is `trending` that keeps films and series together once filtered or sorted. */
      tab?: 'trending' | 'movies' | 'tv' | 'anime' | 'mixed';
      q?: string;
      page?: number;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params.tab) qs.set('tab', params.tab);
    if (params.q) qs.set('q', params.q);
    if (params.page && params.page > 1) qs.set('page', String(params.page));
    if (params.sort) qs.set('sort', params.sort);
    if (params.genre && params.genre > 0) qs.set('genre', String(params.genre));
    if (params.year && params.year > 0) qs.set('year', String(params.year));
    if (params.date_from) qs.set('date_from', params.date_from);
    if (params.date_to) qs.set('date_to', params.date_to);
    if (params.min_rating && params.min_rating > 0) qs.set('min_rating', String(params.min_rating));
    if (params.language) qs.set('language', params.language);
    const qStr = qs.toString();
    return request<DiscoverResponse>(
      `/api/v1/requests/discover${qStr ? `?${qStr}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  listRequests: (
    params?: {
      scope?: 'mine' | 'all';
      status?: string;
      /** `open` lists failed requests first, then pending ones. */
      group?: 'open' | 'added' | 'declined';
      limit?: number;
      offset?: number;
    },
    signal?: AbortSignal,
  ) => {
    const qs = new URLSearchParams();
    if (params?.scope) qs.set('scope', params.scope);
    if (params?.status) qs.set('status', params.status);
    if (params?.group) qs.set('group', params.group);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const qStr = qs.toString();
    return request<MediaRequestsResponse>(
      `/api/v1/requests${qStr ? `?${qStr}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  createRequest: (body: { media_type: 'movie' | 'tv'; tmdb_id: number; is_anime?: boolean }) =>
    request<MediaRequest>('/api/v1/requests', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteRequest: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/requests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminApproveRequest: (id: string, body?: { is_anime?: boolean }) =>
    request<MediaRequest>(`/api/v1/admin/requests/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  adminDeclineRequest: (id: string, note?: string) =>
    request<MediaRequest>(`/api/v1/admin/requests/${encodeURIComponent(id)}/decline`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    }),
  adminGetRequestsConfig: () => request<RequestsConfig>('/api/v1/admin/requests/config'),
  adminSaveRequestsConfig: (cfg: RequestsConfig) =>
    request<RequestsConfig>('/api/v1/admin/requests/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  adminTestArrConnection: (body: {
    service: 'radarr' | 'sonarr';
    slot?: 'radarr' | 'radarr_anime' | 'sonarr' | 'sonarr_anime';
    url: string;
    api_key: string;
  }) =>
    request<ArrTestResponse>('/api/v1/admin/requests/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  adminGetNetworkConfig: () => request<NetworkConfig>('/api/v1/admin/network/config'),
  adminSaveNetworkConfig: (cfg: NetworkConfig) =>
    request<NetworkConfig>('/api/v1/admin/network/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  adminGetCrowdSecStatus: () => request<CrowdSecStatus>('/api/v1/admin/network/crowdsec/status'),
  adminTestCrowdSec: (body: { url: string; api_key?: string }) =>
    request<CrowdSecTestResult>('/api/v1/admin/network/crowdsec/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminListIPBans: () => request<{ bans: IPBan[] }>('/api/v1/admin/security/bans'),
  adminBanIP: (body: { ip: string; reason?: string; duration_minutes?: number }) =>
    request<{ ok: boolean }>('/api/v1/admin/security/bans', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminUnbanIP: (ip: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/security/bans/${encodeURIComponent(ip)}`, {
      method: 'DELETE',
    }),

  // Airlock
  getAirlockStatus: () => request<AirlockStatus>('/api/v1/airlock/status'),
  listMyAirlockDevices: () => request<{ devices: AirlockDevice[] }>('/api/v1/airlock/devices'),
  openAirlockPair: (body?: { label?: string }) =>
    request<AirlockPairWindow>('/api/v1/airlock/pair', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  revokeMyAirlockDevice: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/airlock/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  adminListAirlockDevices: () =>
    request<{ devices: AirlockDevice[] }>('/api/v1/admin/airlock/devices'),
  adminApproveAirlockDevice: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/airlock/devices/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
    }),
  adminRevokeAirlockDevice: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/admin/airlock/devices/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  adminOpenAirlockPair: (body: { user_id?: string; label?: string; ttl_minutes?: number }) =>
    request<AirlockPairWindow>('/api/v1/admin/airlock/pair', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminCreateAirlockKnock: (body: {
    label?: string;
    user_id?: string;
    expires_in_hours?: number;
    max_uses?: number;
    redirect?: string;
  }) =>
    request<{ knock_path: string; expires_at: string }>('/api/v1/admin/airlock/knock', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminResetUserTOTP: (userId: string) =>
    request<{ enabled: boolean }>(`/api/v1/admin/users/${encodeURIComponent(userId)}/totp`, {
      method: 'DELETE',
    }),

  adminGetTogether: () =>
    request<{ config: WatchTogetherConfig; rooms: TogetherRoom[] }>('/api/v1/admin/together'),
  adminSaveTogetherConfig: (cfg: WatchTogetherConfig) =>
    request<WatchTogetherConfig>('/api/v1/admin/together/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  adminEndTogetherRoom: (roomId: string) =>
    request<void>(`/api/v1/admin/together/rooms/${encodeURIComponent(roomId)}`, { method: 'DELETE' }),

  adminGetStreamingConfig: () => request<StreamingConfig>('/api/v1/admin/streaming/config'),
  adminSaveStreamingConfig: (cfg: StreamingConfig) =>
    request<StreamingConfig>('/api/v1/admin/streaming/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),

  adminGetMaintenance: () => request<MaintenanceStatus>('/api/v1/admin/maintenance'),
  adminSaveMaintenanceConfig: (cfg: MaintenanceConfig) =>
    request<MaintenanceStatus>('/api/v1/admin/maintenance/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),
  adminRunMaintenance: (task?: MaintenanceTask) =>
    request<MaintenanceStatus>(
      task
        ? `/api/v1/admin/maintenance/run?task=${encodeURIComponent(task)}`
        : '/api/v1/admin/maintenance/run',
      {
        method: 'POST',
      },
    ),
  adminCancelMaintenance: () =>
    request<MaintenanceStatus>('/api/v1/admin/maintenance/cancel', {
      method: 'POST',
    }),
  adminListBackups: () => request<BackupList>('/api/v1/admin/maintenance/backups'),
  adminCreateBackup: () =>
    request<CreateBackupResponse>('/api/v1/admin/maintenance/backups', {
      method: 'POST',
    }),
  adminDeleteBackup: (name: string) =>
    request<void>(`/api/v1/admin/maintenance/backups/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    }),
  adminStageRestoreFromBackup: (name: string) =>
    request<StagedRestoreInfo>(
      `/api/v1/admin/maintenance/backups/${encodeURIComponent(name)}/restore`,
      { method: 'POST' },
    ),
  adminUploadRestoreBackup: (file: File) =>
    request<StagedRestoreInfo>(
      `/api/v1/admin/maintenance/restore/upload?filename=${encodeURIComponent(file.name)}`,
      {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': 'application/octet-stream' },
      },
    ),
  adminCancelStagedRestore: () =>
    request<void>('/api/v1/admin/maintenance/restore', {
      method: 'DELETE',
    }),
  adminBackupDownloadUrl: (name: string) =>
    `/api/v1/admin/maintenance/backups/${encodeURIComponent(name)}/download`,

  // Collections (feature-flagged, off by default)
  listCollections: (params?: { q?: string; limit?: number; offset?: number }, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const qStr = qs.toString();
    return request<{ collections: CollectionSummary[]; total: number; limit: number; offset: number }>(
      `/api/v1/collections${qStr ? `?${qStr}` : ''}`,
      signal ? { signal } : undefined,
    );
  },
  getCollection: (id: string, signal?: AbortSignal) =>
    request<CollectionDetail>(
      `/api/v1/collections/${encodeURIComponent(id)}`,
      signal ? { signal } : undefined,
    ),
  createCollection: (body: {
    name: string;
    sort_name?: string;
    overview?: string;
    item_ids?: string[];
  }) =>
    request<CollectionDetail>('/api/v1/collections', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCollection: (
    id: string,
    body: { name?: string; sort_name?: string; overview?: string },
  ) =>
    request<CollectionDetail>(`/api/v1/collections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteCollection: (id: string) =>
    request<void>(`/api/v1/collections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addCollectionItems: (id: string, item_ids: string[]) =>
    request<CollectionDetail>(`/api/v1/collections/${encodeURIComponent(id)}/items`, {
      method: 'POST',
      body: JSON.stringify({ item_ids }),
    }),
  removeCollectionItem: (id: string, itemId: string) =>
    request<void>(
      `/api/v1/collections/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    ),
  reorderCollectionItems: (id: string, item_ids: string[]) =>
    request<CollectionDetail>(`/api/v1/collections/${encodeURIComponent(id)}/items/order`, {
      method: 'PUT',
      body: JSON.stringify({ item_ids }),
    }),
  adminGetCollectionsConfig: () => request<CollectionsConfig>('/api/v1/admin/collections/config'),
  adminSaveCollectionsConfig: (cfg: Partial<CollectionsConfig>) =>
    request<CollectionsConfig>('/api/v1/admin/collections/config', {
      method: 'PUT',
      body: JSON.stringify(cfg),
    }),

  // Admin External Ratings
  adminGetRatings: () => request<RatingsStatus>('/api/v1/admin/ratings'),
  adminUpdateRatingsConfig: (body: {
    imdb_enabled: boolean;
    mdblist_api_key?: string;
    clear_mdblist_api_key?: boolean;
  }) =>
    request<RatingsStatus>('/api/v1/admin/ratings/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminTestMDBList: (api_key?: string) =>
    request<MDBListTestResult>('/api/v1/admin/ratings/test-mdblist', {
      method: 'POST',
      body: JSON.stringify({ api_key: api_key ?? '' }),
    }),

  // Watch State Importer & Exporter
  testImportConnection: (body: TestImportConnectionRequest) =>
    request<TestImportConnectionResult>('/api/v1/users/me/import/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importOwnWatchState: (body: WatchStateImportRequest) =>
    request<WatchStateImportResult>('/api/v1/users/me/import/watch-state', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminImportUserWatchState: (userId: string, body: WatchStateImportRequest) =>
    request<WatchStateImportResult>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/import/watch-state`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
  exportOwnWatchState: () => request<WatchStateExport>('/api/v1/users/me/watch-state/export'),
  myImportServers: () => request<MyImportServers>('/api/v1/users/me/import/servers'),
  adminGetImportServers: () => request<{ servers: ImportServer[] }>('/api/v1/admin/import/servers'),
  adminSaveImportServers: (servers: ImportServer[]) =>
    request<{ servers: ImportServer[] }>('/api/v1/admin/import/servers', {
      method: 'PUT',
      body: JSON.stringify({ servers }),
    }),

  // Outbound Notifications & Webhooks
  adminListNotificationChannels: () =>
    request<{
      channels: NotificationChannel[];
      available_events: NotificationEventDefinition[];
    }>('/api/v1/admin/notifications'),
  adminCreateNotificationChannel: (body: {
    name: string;
    provider: NotificationProvider;
    enabled?: boolean;
    events: string[];
    config: NotificationChannelConfig;
  }) =>
    request<NotificationChannel>('/api/v1/admin/notifications', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminUpdateNotificationChannel: (
    id: string,
    body: {
      name?: string;
      enabled?: boolean;
      events?: string[];
      config?: NotificationChannelConfig;
    },
  ) =>
    request<NotificationChannel>(`/api/v1/admin/notifications/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  adminDeleteNotificationChannel: (id: string) =>
    request<void>(`/api/v1/admin/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  adminTestNotificationChannel: (id: string) =>
    request<NotificationTestResult>(`/api/v1/admin/notifications/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),

  // Scoped API Keys
  adminListAPIKeys: () =>
    request<{
      keys: ScopedAPIKey[];
      available_scopes: APIKeyScopeDefinition[];
    }>('/api/v1/admin/api-keys'),
  adminCreateAPIKey: (body: { name: string; scopes: string[]; expires_in_days?: number }) =>
    request<{ api_key: ScopedAPIKey; key: string }>('/api/v1/admin/api-keys', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminRevokeAPIKey: (id: string) =>
    request<void>(`/api/v1/admin/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  adminClearInactiveAPIKeys: () =>
    request<{ removed: number }>('/api/v1/admin/api-keys/clear-inactive', {
      method: 'POST',
    }),

  // In-app user notifications inbox
  listUserNotifications: (limit = 30) =>
    request<{ notifications: UserNotification[]; unread_count: number }>(
      `/api/v1/notifications?limit=${limit}`,
    ),
  markUserNotificationRead: (id: string) =>
    request<{ unread_count: number }>(`/api/v1/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),
  markAllUserNotificationsRead: () =>
    request<{ unread_count: number }>('/api/v1/notifications/read-all', {
      method: 'POST',
    }),
  deleteUserNotification: (id: string) =>
    request<void>(`/api/v1/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearUserNotifications: (all = false) =>
    request<void>(`/api/v1/notifications${all ? '?all=true' : ''}`, {
      method: 'DELETE',
    }),
};

function detectOutputAudioChannels(): number {
  if (typeof window === 'undefined') return 2;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof AudioCtx !== 'function') return 2;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioCtx();
    const max = ctx.destination?.maxChannelCount;
    return typeof max === 'number' && Number.isFinite(max) && max > 0 ? max : 2;
  } catch {
    return 2;
  } finally {
    ctx?.close().catch(() => {});
  }
}

export function detectBrowserCapabilities() {
  const v = document.createElement('video');
  const containers: string[] = [];
  const video_codecs: string[] = [];
  const audio_codecs: string[] = [];

  // When MediaSource (MSE / hls.js) is available, fMP4 HLS remuxes go through MSE rather than
  // native <video>, so codecs that Lune may remux into fMP4 must be checked against MSE too.
  const hasMSE =
    typeof MediaSource !== 'undefined' && typeof MediaSource.isTypeSupported === 'function';

  const canPlayNative = (mime: string, strict = false): boolean => {
    const res = v.canPlayType(mime);
    return strict ? res === 'probably' : res === 'probably' || res === 'maybe';
  };

  const canPlayWithMSE = (mime: string, strict = false): boolean => {
    if (!canPlayNative(mime, strict)) return false;
    return hasMSE ? MediaSource.isTypeSupported(mime) : true;
  };

  if (canPlayNative('video/mp4')) containers.push('mp4', 'm4v');
  if (canPlayNative('video/webm')) containers.push('webm');
  if (canPlayNative('video/quicktime')) containers.push('mov');

  if (canPlayWithMSE('video/mp4; codecs="avc1.640028"')) video_codecs.push('h264');

  // Probe HEVC using hvc1 (Apple/fMP4-standard tag that Lune emits with -tag:v hvc1).
  // Require MSE support when MSE is active so hls.js remuxes don't fail on browsers whose
  // native <video> claims HEVC without MSE HEVC support.
  const hevc8 =
    canPlayWithMSE('video/mp4; codecs="hvc1.1.6.L120.90"', true) ||
    canPlayWithMSE('video/mp4; codecs="hvc1.1.6.L93.B0"', true);
  const hevc10 =
    canPlayWithMSE('video/mp4; codecs="hvc1.2.4.L120.90"', true) ||
    canPlayWithMSE('video/mp4; codecs="hvc1.2.4.L153.B0"', true);
  if (hevc8 || hevc10) video_codecs.push('hevc');

  if (canPlayNative('video/webm; codecs="vp9"')) video_codecs.push('vp9');
  if (canPlayWithMSE('video/mp4; codecs="av01.0.08M.08"')) video_codecs.push('av1');

  if (canPlayWithMSE('audio/mp4; codecs="mp4a.40.2"')) audio_codecs.push('aac');
  if (canPlayNative('audio/webm; codecs="opus"')) audio_codecs.push('opus');
  // Use strict 'probably' + MSE check for Dolby codecs to avoid silent Direct Play / remux
  // on browsers that return 'maybe' without a working AC-3/E-AC-3 decoder.
  if (canPlayWithMSE('audio/mp4; codecs="ec-3"', true)) audio_codecs.push('eac3');
  if (canPlayWithMSE('audio/mp4; codecs="ac-3"', true)) audio_codecs.push('ac3');
  if (canPlayNative('audio/mpeg')) audio_codecs.push('mp3');
  if (canPlayNative('audio/flac')) audio_codecs.push('flac');

  // Browsers do not reliably decode 10-bit H.264 (Hi10P, common in anime).
  const supports_10bit_h264 = false;
  const supports_10bit_hevc = hevc10;

  const displayHDR =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(dynamic-range: high)').matches
      : false;
  const supports_hdr = displayHDR && (supports_10bit_hevc || video_codecs.includes('av1'));

  // Only claim Dolby Vision when the display is HDR AND the browser reports 'probably'
  // (plus MSE support when MSE is active) for DoVi Profile 5, preventing green/purple
  // video on HDR10-only displays or browsers.
  const supports_dovi =
    supports_hdr && canPlayWithMSE('video/mp4; codecs="dvh1.05.06"', true);

  // Only advertise 5.1 (6ch) when BOTH Dolby surround decoding is supported AND the active
  // audio hardware actually exposes >= 6 output channels. Otherwise request stereo (2ch) so
  // Safari/Edge on stereo laptops, phones, and headphones receive FFmpeg's boosted stereo
  // downmix instead of unboosted OS 5.1->2.0 folding or Dolby dialnorm attenuation.
  const supportsDolby = audio_codecs.includes('eac3') || audio_codecs.includes('ac3');
  const max_audio_channels = supportsDolby && detectOutputAudioChannels() >= 6 ? 6 : 2;

  return {
    containers,
    video_codecs,
    audio_codecs,
    supports_10bit_h264,
    supports_10bit_hevc,
    supports_hdr,
    supports_dovi,
    max_audio_channels,
  };
}

/** Compact runtime in whole minutes ("1h 12m", "42m"); clips under a minute show seconds ("45s"), never "0m". */
export function formatRuntime(ms: number): string {
  if (!ms || ms <= 0) return '';
  if (ms < 60000) return `${Math.max(1, Math.floor(ms / 1000))}s`;
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** Time left, as "1h 12m left" / "42m left" / "45s left": whole minutes, matching the Apple TV client. */
export function formatTimeLeft(ms: number): string {
  if (!ms || ms <= 0) return '';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return `${Math.max(1, Math.floor(ms / 1000))}s left`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m left` : `${h}h left`;
  return `${m}m left`;
}

export function formatUptime(seconds: number): string {
  if (!seconds || seconds < 0) return '0s';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatResolution(width?: number, height?: number, includeSD = false): string {
  const w = width ?? 0;
  const h = height ?? 0;
  if (!w && !h) return '';
  if (w >= 3200 || h >= 2000) return '4K';
  if (w >= 1800 || h >= 1000) return '1080p';
  if (w >= 1200 || h >= 700) return '720p';
  if (includeSD) {
    if (w >= 640 || h >= 480) return '480p';
    if (h > 0) return `${h}p`;
  }
  return '';
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function normalizeLangCode(code?: string): string {
  const c = (code ?? '').trim().toLowerCase().split(/[-_]/)[0];
  switch (c) {
    case 'jpn':
    case 'ja':
    case 'jap':
    case 'japanese':
      return 'ja';
    case 'eng':
    case 'en':
    case 'english':
      return 'en';
    case 'fre':
    case 'fra':
    case 'fr':
      return 'fr';
    case 'spa':
    case 'es':
      return 'es';
    case 'ger':
    case 'deu':
    case 'de':
      return 'de';
    case 'kor':
    case 'ko':
      return 'ko';
    case 'zho':
    case 'chi':
    case 'zh':
      return 'zh';
    default:
      return c;
  }
}
