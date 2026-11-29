# AGENTS.md — `LuneServer/lune-web` (Web Client & Admin Console)

This document describes the architecture, conventions, and design invariants of **Lune Web** (`github.com/LuneServer/lune-web`) and how it integrates with Lune Server and Lune Brand.

> **Branch Workflow (keep it simple):**
> - **One task at a time, in this checkout.** Work in the repo's own folder (`../lune`, `../lune-web`, `../lune-brand`, `../lune-apple`). Start with `git status`: if the tree is clean and its branch is already merged into `main`, switch back to `main`; if it has uncommitted changes or an unmerged branch, stop and ask what to do with them (don't stash, switch away from, or build on another task's work). Then fetch, fast-forward `main` (or start from the freshly fetched `origin/main` if it can't), and `git switch -c <type>/<short-topic> main`. Never commit directly to `main`.
> - **Land before you branch.** Branches are short-lived and cover one concern. Once the user merges (or drops) a branch, switch back to `main` and delete it before starting the next task. Don't open a second branch that touches the same area while one is still open.
> - **No worktrees unless the user asks for parallel work.** When they do, use the Claude app's own worktree option (`.claude/worktrees/`), not hand-made `../lune-worktrees/` folders, and only for work that shares no files with anything else in flight. The player, settings, `UserPreferences`/preferences DTOs and `lune-web`'s `src/lib/api.ts` are hot spots: changes there run one after another, never in parallel. Remove the worktree and its branch once the work lands.
> - **Cross-repo features land server-first.** Make the `lune` change (endpoint, DTO) on its branch and get it merged to `main` before building the `lune-web` / `lune-apple` / `lune-brand` side against `main`, using the same branch name in each repo. Don't create combined or integration test branches: `main` is what gets tested on devices.
> - Do not merge, rebase onto, or push unless the user asks.

> **Mandatory Maintenance Rule:** Whenever you implement new functionality or change existing architecture (views, components, API client methods/types, playback capabilities, styling/tokens, routing, or build tooling), **you must update this `AGENTS.md` in the same change**. If you sync tokens or assets from `lune-brand` or rely on new backend endpoints in `lune`, verify those sibling repos and their `AGENTS.md` files stay aligned.

---

## 1. Lune Platform Ecosystem

| Repo | Local Path | Role |
|---|---|---|
| **`LuneServer/lune-web`** (this repo) | `../lune-web` | Official React 19 + TypeScript + Vite + Tailwind CSS v4 web client and admin console. Builds to static assets (`dist/`). |
| **`LuneServer/lune`** | `../lune` | Core Go media server. Exposes `/api/v1/*`, `/stream/*`, `/healthz`, `/openapi.json` and serves `lune-web/dist` directly via `LUNE_WEB_DIR`. |
| **`LuneServer/lune-brand`** | `../lune-brand` | Source of truth for Lune visual identity (`BRAND.md`), Horizon SVG/PNG marks, and design tokens (`tokens.css`, `tokens.json`). |

**Critical deployment constraint:** `lune-web` has **no Node.js runtime in production**. Everything must compile to static HTML/JS/CSS in `dist/` and work when served by `lune`'s `internal/web` SPA handler from the same origin as `/api/*` and `/stream/*`.

---

## 2. Technology Stack & Tooling

- **Runtime/UI:** React 19 (`react`, `react-dom`), TypeScript (`strict: true`), `lucide-react` icons
- **Build & Dev:** Vite 6 (`@vitejs/plugin-react`), Tailwind CSS v4 (`@tailwindcss/vite`)
- **Video Playback:** Native `<video>` element + `hls.js` for HLS remux/transcode streams
- **Typography:** Uniform neo-grotesque sans (`-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'SF Pro Text', 'Inter', system-ui, sans-serif`) with `Inter` loaded via `index.html` and `tabular-nums` for metadata, badges, and durations; system monospace reserved for raw file paths, invite URLs, and admin audit data.

---

## 3. Repository Layout

```text
lune-web/
├── index.html                        # HTML shell, theme-color (#09090B), favicon, Google Fonts (Inter)
├── package.json                      # Scripts: dev, build (tsc -b && vite build), preview
├── tsconfig.json                     # Strict ES2022 + bundler moduleResolution
├── vite.config.ts                    # Vite + Tailwind v4 plugin; dev proxy to http://localhost:5863
├── public/
│   ├── favicon.svg                   # Synced from lune-brand/svg/lune-favicon.svg
│   ├── lune-mark.svg                 # Synced from lune-brand/svg/lune-mark.svg (dark UI)
│   ├── lune-mark-light.svg           # Synced from lune-brand/svg/lune-mark-light.svg (light UI)
│   └── theme-init.js                 # External anti-FOUC theme bootstrap (enables strict CSP script-src 'self')
└── src/
    ├── main.tsx                      # React root mount
    ├── tokens.css                    # Synced from lune-brand/tokens.css (--lune-* CSS variables for dark & light themes)
    ├── index.css                     # Tailwind v4 @import + @theme inline CSS-variable mappings + .lune-backdrop + .lune-poster-grid fluid auto-fill grid + .lune-scrim-left / .lune-scrim-bottom eased backdrop fades (Home hero, item & series pages; straight two-stop gradients left a hard-edged block over dark art in light mode) + theme mark switcher
    ├── lib/
    │   ├── api.ts                    # Typed fetch client (with AbortSignal support), API DTO interfaces, ApiError, codec detection, formatters (including width+height-aware formatResolution)
    │   ├── cache.ts                  # Bounded in-memory Stale-While-Revalidate cache (libraries, Home, My List, per-view grids, item/series details, similar items) with epoch-based invalidation
    │   ├── posterBadges.tsx          # React context & option registry for configurable poster overlay badges (default: none)
    │   ├── skipSegments.ts           # SkipSegmentTracker + auto-skip policy for `plan.segments` (Skip Intro/Recap/Credits, 5 s countdown), mirroring lune-apple
    │   ├── subtitleStyle.ts          # Synced subtitle appearance: defaults (medium/white/background on/outline off = original look), size/colour options, cue box classes & em-scaled outline text-shadow
    │   └── theme.ts                  # Persistent Appearance hook (system default | light | dark in localStorage lune_theme_pref + matchMedia live sync + data-theme/theme-color)
    ├── App.tsx                       # App shell, session bootstrap, view state, "Horizon" layout (AppSidebar on md+, MobileTopBar + MobileTabBar below md, CommandPalette with ⌘K / Ctrl+K / "/" and its command list incl. admin Console sections), Home/Library/Search views
    └── components/
        ├── shell/                    # App frame ("Horizon" redesign)
        │   ├── nav.tsx               # ShellTarget (subset of App's View), ShellNavProps, LibraryIcon, ⌘/Ctrl shortcut label, user initial
        │   ├── AppSidebar.tsx        # Sticky full-height sidebar (md+; icons only at md, icons + labels at lg, 76/232px) in the canvas colour with a solid hairline right edge: Search (opens palette), Home, My List, Requests, Libraries (live scan % from `scanPercent`), Console (admin), Pair a device, AccountMenu. Only the nav list scrolls so the account menu is never clipped. In the Console (`consoleNav` set) the main list is replaced by "Back to Lune" and the Console sections (`CONSOLE_SECTIONS`) with their badges (warning badges also show as a dot at md), and the Console row is hidden
        │   ├── AccountMenu.tsx       # Account popover (Settings → PreferencesModal, Theme, Sign out); `avatar` variant (phone top bar) also carries Pair a device and Console
        │   ├── CommandPalette.tsx    # ⌘K palette: debounced (160 ms) `listSeries({q})` + `listItems({q, limit: 30})` → Titles (series + non-episode items, max 6) and Episodes (max 4), filtered "Go to" commands, and "Show all results [in <library>]" which sets App's `search` (the full results grid). Arrow keys/Enter/Esc, combobox + listbox ARIA, full-screen sheet below sm
        │   └── MobileNav.tsx         # Below md: sticky MobileTopBar (logo + avatar AccountMenu) and fixed MobileTabBar (Home, Libraries sheet incl. Requests, Search → palette, My List); `MOBILE_TAB_BAR_PADDING` pads content above it (safe-area aware)
        ├── AppLink.tsx               # Semantic SPA <a href> wrapper + route path helpers (enables native Right-Click -> Open in New Tab, Cmd/Middle-Click, and Copy Link)
        ├── LuneMark.tsx              # Theme-adaptive Horizon logo switcher (dark/light SVG)
        ├── ThemeSwitcher.tsx         # 3-way Appearance selector (Auto/System, Light, Dark) used in header, AuthScreen, and PreferencesModal
        ├── AuthScreen.tsx            # First-run admin setup (/api/v1/setup), login (/api/v1/auth/login) with TOTP 2FA / recovery code step, and invite acceptance (/invite/:token)
        ├── TotpEnrollmentScreen.tsx  # Forced 2FA QR enrollment & recovery code screen when an admin enforces totp_required on a user or invite
        ├── MediaCard.tsx             # 2:3 poster card with configurable poster badges (default: none; resolution/HDR/Dual Audio/rating) & continue-watching progress bar; with `progress` it shows the time left ("42m left", `formatTimeLeft`, also on the item page's Resume button) instead of the runtime
        ├── SeriesCard.tsx            # 2:3 TV/Anime series card with configurable poster badges (default: none; seasons/resolution/HDR/Dual Audio/rating)
        ├── MediaListRow.tsx          # Horizontal list-view rows (MediaListRow & SeriesListRow) for Poster/List view switching
        ├── LibraryFilterBar.tsx      # Facet-driven library filter bar (genre, content rating, year, min rating, watched status, 4K/HDR/Dual Audio)
        ├── home/
        │   ├── BackdropCard.tsx      # 16:9 Continue Watching / Next Up card, the web twin of Apple TV `LuneBackdropCard`: episode still (or backdrop), inset white progress bar, top-right time-left / "Next up" / "Watched" badge, title + `S01E05 · Episode title` (`episodeCode` matches Apple TV `LuneShellFormat.episodeCode`), hover/focus `onFeature` for the hero, optional remove ×
        │   └── HomeHero.tsx          # Home backdrop hero, the web twin of Apple TV `HeroBannerView`: features the Continue Watching / Next Up card under the pointer or keyboard focus (450 ms debounce), else the first up-next entry, else the first recently added title; cross-fades backdrops; Resume/Play (or View series) + Details; fades to the canvas on the left and bottom
        ├── MediaShelf.tsx            # Horizontal scrolling home shelf with prev/next controls & edge fades
        ├── CastShelf.tsx             # Horizontal cast portrait shelf with lazy-cached person headshots, automatic retry, monogram fallback, and click-to-discover
        ├── IdentifyModal.tsx         # Admin visual TMDB Identify & Re-Match modal (search candidates with poster/year/overview/TMDB ID and bind exact ID; lists the item's/series' locked fields, which a re-match keeps)
        ├── ImageEditorModal.tsx      # Admin Edit Images modal (Poster/Backdrop tabs with lock marks; current image, Upload (JPEG/PNG/WebP ≤10 MB, checked client-side too) and Reset to automatic; grid of TMDB candidates with language filter (Intl.DisplayNames), size and votes; every action applies at once and locks)
        ├── MetadataEditorModal.tsx   # Generic admin metadata editor with a Locked/Unlocked pill per field (plus a `cast` field kind: reorderable name/role rows stored as JSON via castFieldValue/parseCastField, and an "Edit images…" header link; `suggestions` offers existing values for list fields — the item and series pages pass the library's genres from `api.getLibraryFacets` when the editor opens, shown as chips matching the entry being typed, so admins reuse genres instead of creating near-duplicate filters) (editing a field locks it unless its pill was toggled by hand; client-side year/rating/date checks; comma-separated lists via parseListField; server errors such as a 409 near-duplicate series rename shown inline)
        ├── MediaInfoModal.tsx        # Frosted technical Media Info sheet (container, bitrate, file size, release group, admin file path, video/audio/subtitle streams)
        ├── SeriesDetailPage.tsx      # Full-bleed series detail page (Horizon: full-strength backdrop up to 660px with the title (up to 60px) on it, poster on phones only, pill buttons, "Your progress" card with the next episode on lg+, segmented season picker, light episode rows with the next episode outlined and only number/title/runtime/rating/synopsis (file details live in Media Info; no placeholder when there is no synopsis), a "Watched" tag on the still, row buttons shown on hover/focus (always on phones), neutral eyebrow and watched marks; text one size up below the header): Anime/TV eyebrow, synopsis, watchlist/favorite/mark-watched toggles, admin cog (refresh/re-match series, Edit Series Metadata via `MetadataEditorModal` + `api.updateSeriesMetadata`, Edit Series Images via `ImageEditorModal` + `api.*SeriesImage*`; a rename or title unlock navigates to the series' new title), clickable genres/studios/cast, season & Specials/OVAs tabs with bulk mark watched, episode list with progress, Next Up, and local More Like This shelf
        ├── ItemDetailPage.tsx        # Full-bleed item detail page (Horizon: same backdrop/title/pill-button header as the series page, poster on phones only; overview straight under the title, before the buttons; audio/subtitle pre-play choice as one compact row of pill selects, shown only when there is a choice (2+ audio tracks or any subtitles); neutral series eyebrow and "Watched" tags; text one size up below the header): resume/start-over/watched state, pre-play audio & subtitle pickers, user ⋯ menu (Media Info, Download Original, Copy Stream URL, Reset Progress), admin ⚙ cog (Refresh, Re-Match, Edit Metadata via `MetadataEditorModal` + `api.updateItemMetadata`, Edit Images via `ImageEditorModal` + `api.*ItemImage*`, each with its locked count), clickable series breadcrumb & Prev/Next + More from Season shelf, clickable chapters (16:9 chapter still shelf when thumbnails exist, compact pill row fallback), clickable genres/credits/cast, and local More Like This shelf
        ├── TheaterPlayer.tsx         # Full-viewport player (`fixed inset-0`; the shell is not rendered on `/watch`). Horizon controls: scrub bar split into one segment per chapter when `show_chapter_markers` is on and there are 2+ chapters (intro/credits/recap/preview segments dimmer, hovered one taller; otherwise one plain bar); two labelled buttons open frosted side panels (bottom sheet on phones) instead of separate menus: **Audio & Subtitles** (`openMenu` `playback`; tabs Tracks / Subtitle look / Quality & speed) and **Episodes** (`episodes`; tabs Chapters / Episodes, the season list fetched with `getSeriesDetail` when first opened); white Skip pill with a countdown ring during auto-skip; **Up Next starts when the closing credits do** (last `outro` segment ending within 20 s of the end; 10 s countdown, else at end of file with 5 s as before): the picture is transformed and clipped into a rounded corner card while the next episode's backdrop, title, overview, "Play next in N" (fills as it counts) and "Watch credits" fill the stage; seeking back before the credits or clicking the card dismisses it. Direct Play / hls.js, quality/audio/subtitle/speed/chapters menus with 16:9 chapter stills, scrubber hover preview (trickplay sprite-sheet tile from `plan.trickplay` (AVIF/WebP/JPEG; tile chosen by binary search over `timestamps_ms` when the server de-duplicated tiles, else `floor(ms / interval_ms)`) via CSS background positioning, all sheets preloaded on first scrub, falling back to chapter stills / timestamp bubble when absent or broken), quick Sub/Dub toggle, Skip Intro/Recap/Credits/Preview pill driven by `plan.segments` (chapter markers + TheIntroDB / IntroDB, falling back to skippable chapters on older servers) with auto-skip (`lib/skipSegments.ts`) & chapter ticks (hidden when `userPreferences.show_chapter_markers === false`; skip pill unaffected), embedded+sidecar WebVTT cue renderer styled by `preferences.subtitle_style` (player menu changes apply instantly and save to `PATCH /api/v1/users/me` after 600ms, flushed on close; falls back to the legacy `lune_player_sub_size` localStorage size until a style is first saved), stats overlay (Pipeline reads "Original file, unprocessed" for Direct Play, else Original (remuxed) / Transcoded per stream), progress sync, Up Next countdown
        ├── SubtitleStyleControls.tsx # Shared subtitle size/colour/background/outline controls (compact in the player's subtitle menu, with a live dark-themed sample cue in PreferencesModal)
        ├── PreferencesModal.tsx      # User preferences dialog: wide two-pane settings window (`max-w-4xl`, fixed height; section rail on sm+, horizontal tab strip + full-screen sheet on mobile) with grouped `SettingsGroup`/`SettingRow`/`ToggleRow` cards and one pinned Save footer. Sections: **Playback** (autoplay next, Show chapter markers `show_chapter_markers`, Skip intros & credits group with Skip intro / Skip recap / Skip credits selects `auto_skip_intro` / `auto_skip_recap` / `auto_skip_credits`: Off / After 5 seconds / Instantly, matching Apple TV Settings; Off still shows the Skip button), **Audio & Subtitles** (Anime Subbed/Dubbed choice saved as `anime_audio`, applied by the server to anime-library items only (always one of the two; Subbed is the server default), default audio language ("File's default track" when unset) and subtitle language, "Always show subtitles" `subtitles_enabled` (when off, the server still turns subtitles on for audio in another language; anime follows `anime_audio` when set), synced Subtitle Appearance `subtitle_style` via `SubtitleStyleControls` with a live sample cue), **Appearance** (ThemeSwitcher, combine Next Up toggle, poster badges, default none), **Account & Security** (display name, TOTP 2FA enrollment/recovery codes; 2FA inputs swallow Enter so they never submit the preferences form). The server's preferences PATCH replaces the whole object, so saves spread the last-fetched preferences first and fields the dialog doesn't edit (`max_bitrate`, future ones) survive. Esc closes it. Add new settings to an existing section (or a new `SECTIONS` entry), not as another stacked block
        ├── RequestsPage.tsx          # User-facing Media Requests & Discover page (/requests): TMDB discovery/search with Seerr-style filters (sort, genre, year, min score, language, Not in Library toggle; previous results stay mounted and dimmed while a category/filter change fetches so the grid never collapses), frosted request confirmation modal, My Requests & admin All Requests tabs (neutral App Store-compliant UX)
        ├── DevicePair.tsx            # RFC 8628 TV/mobile device pairing code approval
        ├── AdminConsole.tsx          # Category-routed admin console shell (/console, /console/libraries, /console/requests, /console/users, /console/invites, /console/playback, /console/network, /console/maintenance, /console/activity): page title (24px) + subtitle, content up to 1200px wide. On md+ its sections are listed in the app sidebar (it reports section badges through `onBadgesChange`); below md it shows its own horizontal section strip, scrolled to the current section. Console type scale: body and controls 14px (`text-sm`), small labels 13px, badges/eyebrows 12px; nothing under 12px
        └── console/
            ├── ConsoleOverview.tsx   # Console home: server/library stats, system alerts, live active playbacks (with stop), and recent activity feed
            ├── MediaFolderInput.tsx  # The add-library path field as a folder dropdown (combobox) fed by `GET /api/v1/admin/media-folders` (`api.listMediaFolders`): opens on focus/click/ArrowDown at the typed path's parent or the media directory, shows the listed path, › (only on folders with subfolders) browses into a folder, where **‹ Back to <parent>** goes up and **Use <folder>** picks the folder being viewed, folders already used by a library are disabled and labelled; typing a path still works, and without a media directory it is a plain field (placeholder `<media dir>/<kind>`)
            ├── ConsoleLibraries.tsx  # Library registration (movies/shows/anime/music/other; picking a folder in `MediaFolderInput` fills the path, and while no name is typed also the name and a type guessed from the folder name), a **Scan now** button (incremental scan; the server also re-processes items whose `.nfo`, local artwork or subtitle sidecars changed) and a ⋯ menu with **Re-scan all files…** (`force=true`, behind an inline confirmation that warns it re-probes and re-matches every file), both started asynchronously (immediate library refetch so the `scanning` pill and 2.5s status polling start at once; error panel auto-expands when a watched scan finishes with errors), live scan progress (`ScanStatus.total` from the server; `scanPercent()` in `lib/api.ts` = `floor(scanned/total*100)`, `null`/indeterminate while `total` is 0) shown as a `Scanning… N%` button label, pill and thin progress bar with Scan now / Re-scan all files disabled while running (the Overview card shows the same percentage); `POST /libraries/{id}/scan` is idempotent and returns the live status if already running, deletion, and an expandable scan-error panel (per-file path + reason from `scan.error_samples` / `last_error`)
            ├── ConsoleRequests.tsx   # Admin Requests Queue (approve, decline with note, retry, delete) & Radarr/Sonarr (+ optional Anime instances) integration settings with connection test and profile/root-folder loaders
            ├── ConsoleUsers.tsx      # Multi-user accounts, roles, per-user library ACLs, request/auto-approve permissions, session inspection/revocation, password reset, enable/disable, delete
            ├── ConsoleInvites.tsx    # Expiring invite link creation (with role/library scoping & canonical public_url origin), one-time link copy, and revocation
            ├── ConsolePlayback.tsx   # Hardware transcoding & FFmpeg probe diagnostics (`transcoder` status, HW accel backend, render device, HDR/DoVi tone-mapping) + live playback & transcoding limits settings (server-wide & per-user concurrent transcode caps, idle transcode timeout, `introdb_enabled` switch, labelled "Community Skip Timestamps", for TheIntroDB + IntroDB skip-segment lookups)
            ├── ConsoleNetwork.tsx    # Access mode & networking settings (Entirely Local, Built-in ACME HTTPS + Cloudflare DNS-01, Reverse Proxy, Tailscale), LAN-only Admin Console switch, IP allowlist/blocklist, and active IP ban management
            ├── ConsoleMaintenance.tsx # Periodic housekeeping status, last-run metrics (including chapter stills generated/unreadable, "Resumed" and "New media" passes, an auto-resume notice while `chapters_resume_pending`, and a queued notice while `new_media_pending`), manual "Run Maintenance Now", and live-editable schedule/task retention, chapter stills & Scrubbing Previews (trickplay toggle, interval, thumbnail width, per-task Run) settings. Manual runs (full pass or per-task Run) never report plain success for work that did not run: `describeRun` reads `last_run.outcome`/`last_run.skipped` (falling back to the legacy `skipped_*_busy` flags) and shows a warning such as "Chapter Stills skipped (Chapter Stills: Playback in progress)", and the Last Pass Summary lists each skipped task with its reason
            ├── ConsoleActivity.tsx   # Searchable & filterable security/activity audit log
            ├── auditUtils.ts         # Shared audit event categorization and alert detection helpers
            └── sections.ts           # `ConsoleSection` type, `CONSOLE_SECTIONS` (id, label, icon, palette keywords) shared by the sidebar, the phone strip and the command palette, and `ConsoleBadges`
```

---

## 4. Application Architecture & Data Flow

### Authentication & Session Bootstrap (`App.tsx`, `AuthScreen.tsx`, `src/lib/api.ts`)
- All API calls go through `request<T>()` in `src/lib/api.ts` using `credentials: 'include'` so the browser sends `lune`'s `HttpOnly` `lune_session` cookie automatically.
- On startup, `App.tsx` calls `GET /api/v1/system/info`:
  - If `setup_required` is `true`, `AuthScreen` renders initial administrator setup (`POST /api/v1/setup`).
  - Otherwise, it calls `GET /api/v1/auth/me` to hydrate the current user or show the sign-in screen (`POST /api/v1/auth/login` with `client_kind: 'web'`).
- Admin-only UI (Console button, `AdminConsole`, metadata re-match in `PlayerModal`) is gated on `user.role === 'admin'` (server also enforces 403).

### Navigation & View Architecture (`App.tsx`)
- Current navigation is managed via discriminated-union `View` state in `App.tsx`:
  - `{ kind: 'home' }` — `HomeHero` backdrop above the padded content, then a horizontal scrolling Continue Watching shelf of 16:9 `BackdropCard`s (by default combined & deduplicated with `/api/v1/playback/next-up` sorted by recent activity, or split into separate Continue Watching and Next Up shelves when `combine_next_up` is disabled; inline `×` removal on every card: in-progress items clear progress via `DELETE /api/v1/items/{id}/progress`, and episodes (in progress or Next Up) also call `DELETE /api/v1/playback/next-up/{id}` so the series does not come straight back as Next Up until one of its episodes is played again), My Watchlist shelf (when non-empty, with inline `×` removal), and "Recently Added in \<Library\>" shelves (up to 15 items inline; `shows` render `SeriesCard`, `anime` renders both `SeriesCard` and standalone anime film `MediaCard`, other libraries render `MediaCard` excluding raw episodes)
  - `{ kind: 'mylist'; tab: 'watchlist' | 'favorites' }` — Dedicated personal Watchlist & Favorites view (`/my-list`, `/my-list/favorites`) with tab counts, Poster/List view toggle, and inline `×` removal
  - `{ kind: 'requests' }` — Native Media Requests & Discover page (`/requests`), shown in the top nav bar only when `systemInfo.requests_enabled` is `true` and the user is permitted (`user.role === 'admin' || user.can_request !== false`)
  - `{ kind: 'recent'; libraryId: string }` — Focused "Recently Added" view (`/libraries/:id/recent`) capped at the latest 30 additions with Poster/List view toggle
  - `{ kind: 'discover'; filterKind: 'genre' | 'person' | 'studio'; value: string }` — Local library discovery view (`/discover/:kind/:value`) triggered by clicking genres, studios, directors, writers, or cast portraits, with sort and Poster/List view toggle
  - **Infinite scroll (Library & Discover item grids):** `GET /api/v1/items` is fetched in `GRID_PAGE_SIZE` (120) pages via `limit`/`offset`; `gridState` and the cached `GridViewData` carry `itemsTotal` (server `total`) and `itemsOffset` (raw rows fetched, before client-side episode filtering). An `IntersectionObserver` sentinel under the grid (`gridLoadMoreFooter`, 1200px root margin, re-armed after each page) loads the next page until `itemsOffset >= itemsTotal`; a failed page stops auto-paging and shows a Retry button. Appended pages are written back to `viewCache` so Back/Forward restores every loaded page. Anime libraries query `kind=movie` so episodes don't consume the page budget; `shows` libraries list series only (unpaginated `/api/v1/series`).
  - `{ kind: 'library'; libraryId: string }` — Dedicated library browse view defaulting to `title` (A–Z) with facet-driven `LibraryFilterBar` (genre, content rating, year, min rating, watched status, 4K/HDR/Dual Audio), Poster/List view toggle (`localStorage` `lune_view_mode`), Favorites filter toggle, sort selector (`title`, `recent`, `year`, `rating`), and `All` / `Series` / `Films` filter pills for `anime` libraries containing both series and films
  - `{ kind: 'pair' }` — RFC 8628 device code approval (`DevicePair`)
  - `{ kind: 'console'; section: ConsoleSection }` — Category-routed admin console (`/console` Overview, `/console/libraries`, `/console/requests`, `/console/users`, `/console/invites`, `/console/playback`, `/console/network`, `/console/activity`)
  - `{ kind: 'series'; libraryId: string; title: string }` — Full-bleed TV series page (`/series/:libraryId/:title`)
  - `{ kind: 'item'; itemId: string }` — Full-bleed media item page (`/items/:id`)
  - `{ kind: 'watch'; itemId: string }` — Routed full-viewport media player page (`/watch/:id`) so browser Refresh stays in the player and Back returns cleanly to the item/series page
- Unauthenticated `/invite/:token` URLs route to `AuthScreen` in invite-acceptance mode (`GET /api/v1/invites/{token}` + `POST /api/v1/invites/{token}/accept`).
- Search starts in the `CommandPalette` (sidebar Search button, phone Search tab, ⌘K / Ctrl+K, or "/" outside text fields; never on `/watch`). Its "Show all results" rows set App's `search` state, which overrides Home (everything) or a Library view (scoped) with the full results grid; `navigateTo` clears it.
- Instant Back/Forward navigation: `App.tsx` tracks per-history-entry scroll positions (`scrollRestoration = 'manual'`), cancels superseded in-flight fetches with `AbortController`, and hydrates Home, My List, Library/Recent/Discover views, `ItemDetailPage`, and `SeriesDetailPage` synchronously from `src/lib/cache.ts` (stale-while-revalidate with epoch invalidation on mutations) while `CastShelf` uses `loading="lazy"` / `decoding="async"` with automatic transient-error retries so person headshots recover cleanly across rapid back/forward navigation.
- Overlays (`SeriesModal`, `PlayerModal`, `TheaterPlayer`) sit above the main view. On `/watch` the shell (sidebar, phone bars, palette shortcut) is not rendered and `TheaterPlayer` fills the window; it has its own Back control.

### Playback Architecture (`TheaterPlayer.tsx`, `src/lib/api.ts`)
- `detectBrowserCapabilities()` probes `<video>.canPlayType(...)` alongside `MediaSource.isTypeSupported(...)` (when MSE/`hls.js` is active) and `matchMedia('(dynamic-range: high)')` for containers (`mp4`, `m4v`, `webm`, `mov`), video codecs (`h264`, `hevc` 8/10-bit via `hvc1`, `vp9`, `av1`), audio codecs (`aac`, `opus`, strict `probably`+MSE `eac3`/`ac3`, `mp3`, `flac`), HDR10/Dolby Vision display+decode support (avoiding false DoVi claims on HDR10-only/SDR displays), and max audio channels (6ch only when Dolby surround is supported, else 2ch).
- `api.negotiatePlayback(itemId, opts)` calls `POST /api/v1/items/{id}/playback` and receives a `PlaybackPlan` (`mode: 'direct' | 'remux' | 'transcode'`, `video_copy`, `audio_copy`, `hw_accel`, signed `stream_url`, `audio_tracks`, `subtitles` including bitmap burn-in tracks, `resume_position_ms`). Pre-play bitmap burn-in subtitle selection on `ItemDetailPage` passes `burnSubtitleStreamIndex` into `TheaterPlayer`.
- Direct Play sets `video.src` directly with automatic one-shot fallback to transcode if the browser fails to decode, stalls before `loadedmetadata`, or decodes video-only with silent/unsupported audio; fMP4 HLS (`remux` / `transcode`) attaches via `hls.js` (180 MB buffer headroom, 120s back-buffer, `maxBufferHole`/`nudgeOffset` gap handling, 60s fragment timeout, bounded network retry with HTTP status-aware errors, `swapAudioCodec` media recovery) or native HLS on Safari.
- `TheaterPlayer` tracks HLS seek offsets (`streamOffsetSec`) so timeline display, progress sync, WebVTT subtitle cues, and chapter skip markers stay synced to absolute media time, tears down outgoing `hls.js` sessions before renegotiation (preventing stale error flashes), uses a frosted buffer spinner for loading/buffering, preserves autoplay intent across rapid seeks, exposes detailed Playback Telemetry (including clear `Direct Play` / `Direct Stream` / `Direct Stream · Audio Transcode` / `Transcode` mode labels; no mode pill in the top OSD bar).
- Previous transcode/playback sessions are stopped cleanly via `DELETE /api/v1/playback/sessions/{id}` on renegotiation (seek/quality/audio/burn-in change) or player close.
- Text subtitles stream progressively as WebVTT from signed `/stream/sub/...` URLs (with `?start=<sec>` fast seeking for embedded MKV tracks), render safely formatted `<i>`/`<b>`/`<u>` cues positioned cleanly inside the active letterboxed video frame with persisted size (`sm`/`md`/`lg`) and sync offset (cues without cue settings share the bottom box; cues carrying WebVTT `line:`/`position:` percentages, which the server emits for converted ASS signs, karaoke and `\an7-9` top lines, each get their own `PlacedCueBox`: the box edge named by the setting's keyword (`line:N%,start|center|end`, `position:N%,line-left|center|line-right`, text aligned by `align:`) sits on the point, matching the server's ASS converter and the Apple TV player, and the measured box is then clamped inside the picture. Cues with a `position` setting are typeset ASS signs and draw without the `subtitleBoxClass` background and with the outline on, keeping the user's size and colour; top-aligned dialogue (`line` only) keeps the full synced subtitle style), and mirror to a hidden native `TextTrack` only while in Picture-in-Picture; bitmap PGS/VobSub tracks trigger server-side burn-in when explicitly selected.
- Watch progress syncs periodically to `PUT /api/v1/items/{id}/progress`; near completion, `GET /api/v1/items/{id}/next` drives the Up Next auto-advance countdown, and `navigator.mediaSession` exposes OS media key controls.

### API Contract Alignment
- **Skip segments & auto-skip (`src/lib/skipSegments.ts`):** `SkipSegmentTracker` mirrors lune-apple's tracker of the same name. The segment under the playhead shows the pill; per the user's `auto_skip_*` mode it stays a button (`off`), skips at once (`instant`) or counts down 5 s on the playhead (`countdown`, so pausing pauses it; seeking backwards within the segment restarts it) with a **Watch** button and `Escape` to cancel. Each segment auto-skips at most once per playback (skipped or cancelled → button only), never with under 2 s of it left. `auto_skip_credits` covers `outro`/`preview` for episodes only; credits that run to within 3 s of the end only auto-skip when there is a next episode and `autoplay_next` is on, and skipping them starts the next episode (`onSelectItem`). Movie credits are never auto-skipped. `S` skips the active segment.
- **Metadata editor & locks:** `ITEM_LOCKABLE_FIELDS` / `SERIES_LOCKABLE_FIELDS` mirror the server's lockable fields. `MediaItemDetail` and `SeriesDetail` carry `locked_fields`. The editors always send the full `locked_fields` list (so unlocking works) plus only the changed values; an emptied year or rating is sent as `0` (clear). Series edits are addressed by `library_id` + current `title`, with `new_title` for renames; the response's `title` is where the series now lives. `poster`/`backdrop` locks (`ImageLockField`, `isImageLock`) belong to Edit Images only: the metadata editor filters them out of its lock list and the server keeps them regardless. Artwork URLs from the server already carry `?v=`, so cache busting goes through `withCacheBust()` (adds `&b=`). Image uploads send the `File` as the raw request body with its own `Content-Type`.
- `src/lib/api.ts` currently holds hand-maintained TypeScript interfaces and endpoint wrappers mirroring `lune`'s OpenAPI 3.1 contract (`/openapi.json`).
- **Rule:** Never invent or drift field names. Always verify request/response shapes against `../lune/internal/api/*.go` (or `/openapi.json`). If `openapi-typescript` codegen is introduced later, update this section immediately.

---

## 5. Visual Design & Brand Rules

Follow `../lune-brand/BRAND.md` strictly:
- **Aesthetic & Themes:** Calm, cinema-first minimalism — supports **Auto (Match Device)** (`prefers-color-scheme`, default), **Dark** (`#09090B`), and **Light** (`#F5F5F7`) via `useTheme` (`src/lib/theme.ts`), `<ThemeSwitcher />`, and anti-FOUC bootstrap in `index.html`. `TheaterPlayer` explicitly pins `data-theme="dark"` so video playback stays cinema-dark even in Light Mode. Frosted translucency (`backdrop-blur-xl backdrop-saturate-150`) is used selectively on the sticky header, floating detail controls, modals, and player OSD menus.
- **Tokens:** Use `--lune-*` tokens from `src/tokens.css` and Tailwind v4 semantic `@theme inline` utilities from `src/index.css` (`canvas`, `surface`, `elevated`, `hairline`, `tone`, `ink`, `ink-secondary`, `ink-muted`, `accent`, `accent-hover`, `on-accent`, `telemetry`, `healthy`, `warning`, `danger`). Use `tone` (white in dark mode, `#1D1D1F` in light mode) for translucent UI borders, pills, and dividers; reserve literal `white`/`black` for overlays directly atop video or poster artwork.
- **Contrast:** Primary CTA buttons using Pure White (`bg-accent`, `#FFFFFF`) must use Obsidian ink (`text-on-accent`, `#09090B`) for AAA contrast.
- **Typography:** Uniform sans-serif (`SF Pro` / `Inter`) with `tabular-nums` across headings, UI, badges (`4K`, `HDR`, `DUAL`), durations, and media specs; reserve `font-mono` strictly for raw paths, invite URLs, IPs, and audit payloads in the Admin Console.
- **Logo hygiene:** Use `/lune-mark.svg` and `/favicon.svg` as-is from `lune-brand`; do not rotate the mark, add glow drop-shadows to the wordmark, or combine with film/play-button clichés.
- **Token/asset sync:** Never diverge `src/tokens.css` or `public/*.svg` from `../lune-brand` without updating `lune-brand` first.

---

## 6. Development & Verification Commands

Local development (requires `lune` running on `http://localhost:5863`, proxied by `vite.config.ts`):

```bash
npm install
npm run dev
```

Type-check and production build (run before concluding any change):

```bash
npm run build
```

Test the production bundle served directly by Lune Server:

```bash
LUNE_WEB_DIR="$(pwd)/dist" go run -C ../lune ./cmd/lune
```

---

## 7. Keeping Documentation Up to Date

When implementing new functionality in `lune-web`, update:
1. **This file (`AGENTS.md`):** Keep the file tree, component responsibilities, view/routing model, playback capabilities, API client strategy, and commands accurate.
2. **Backend contract (`../lune`):** If a UI feature requires new endpoints or DTO fields, keep `src/lib/api.ts` in lockstep with `../lune/internal/api/` and update `../lune/AGENTS.md` when backend behavior changes. Make those edits on the same-named branch in `../lune`, never on whatever branch happens to be checked out there (if that checkout holds another task's work, ask first).
3. **Brand assets (`../lune-brand`):** If new semantic colors, radii, or icon variants are needed, add them to `../lune-brand` first and sync back into `lune-web`. Do this on the same-named branch in `../lune-brand`, never on whatever branch happens to be checked out there (if that checkout holds another task's work, ask first).
