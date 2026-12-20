# AGENTS.md — `LuneServer/lune` (Server & Web Client)

Core Go media server and bundled React 19 / TypeScript / Vite / Tailwind CSS v4 web client (`web/`). Ships as a single `CGO_ENABLED=0` container (`ghcr.io/luneserver/lune`) with embedded ACME HTTPS, SQLite (WAL + FTS5), FFmpeg Direct Play / HLS streaming, and OpenAPI 3.1 (`/openapi.json`).

---

## Workflow

- **Keep `main` clean; work in branches or isolated worktrees.** Never commit directly to `main`.
- **Parallel work:** Prefer one isolated worktree per task/idea (e.g. T3 Code worktree threads or `git worktree`), branched from `origin/main` as `<type>/<short-topic>`. Delete the worktree and local branch once merged.
- **Hot-spot files:** Avoid running two parallel branches that heavily edit `web/src/lib/api.ts`, `UserPreferences` DTOs, or `TheaterPlayer.tsx` at the same time—rebase or sequence those.
- **Cross-repo features (`lune-apple` / `lune-android`):** Land server API/DTO changes in `lune` `main` first, then build native client changes against `main`.
- **Never merge, rebase onto, or push unless the user asks.**
- **Keep this file lean:** Only update `AGENTS.md` when build/test commands, top-level package layout, or core invariants change. Do **not** append per-PR changelogs here—put deep subsystem details in [`docs/architecture/server.md`](docs/architecture/server.md) or [`docs/architecture/web.md`](docs/architecture/web.md).

---

## Ecosystem

| Repo | Local Path | Role |
|---|---|---|
| **`LuneServer/lune`** (this repo) | `../lune` | Core Go server (`cmd/`, `internal/`) + bundled web client & admin console (`web/`). |
| **`LuneServer/lune-apple`** | `../lune-apple` | Native Apple clients (tvOS 26+ first; Swift 6, SwiftUI Liquid Glass, AetherEngine/AVKit). |
| **`LuneServer/lune-android`** | `../lune-android` | Native Android clients (Android TV first; `minSdk 26`, `targetSdk 35`). |
| **`LuneServer/lune-brand`** | `../lune-brand` | Source of truth for visual identity (`BRAND.md`), Horizon SVG/PNG marks, and design tokens (`tokens.css`, `tokens.json`). |

---

## Repository Map

```text
lune/
├── cmd/lune/                    # CLI entrypoint, slog setup, wiring, graceful shutdown
├── internal/
│   ├── api/                     # Chi + Huma v2 HTTP routes, OpenAPI 3.1, auth middleware, SSE events
│   ├── auth/                    # Argon2id passwords, TOTP 2FA, sessions, RFC 8628 device flow, ACLs, profiles
│   ├── config/                  # LUNE_* env config + runtime network_config merge
│   ├── edge/                    # HTTP (:5863) & CertMagic ACME HTTPS (:443/:80), connection limits
│   ├── events/                  # In-process pub-sub hub for SSE catalog & user state events
│   ├── importer/                # Watch-state import/export (Plex, Jellyfin, Emby, JSON) with SSRF netguard
│   ├── library/                 # Incremental scanner, filename/anime parser, sidecars/subtitles, fsnotify watcher
│   ├── maintenance/             # Periodic housekeeping (artwork/trickplay/chapter stills, cache, SQLite optimize)
│   ├── metadata/                # ffprobe, local .nfo, TMDB v3 enricher, image/person/vote providers
│   ├── notifications/           # Outbound alerts (Discord, ntfy, Pushover, SMTP, webhook) for requests, scans, bans
│   ├── ratings/                 # IMDb dataset + optional MDBList ratings sync & Discover warming
│   ├── requests/                # Native Media Requests (TMDB Discover, approval workflow, Radarr/Sonarr v3)
│   ├── security/                # CSP/COOP/CORP headers, CSRF/Origin checks, EdgeGuard rate-limiting, IP resolver
│   ├── segments/                # Skip segments (MKV chapters + cached TheIntroDB/IntroDB)
│   ├── store/                   # Pure-Go SQLite (modernc.org/sqlite) WAL split pools, FTS5, embedded migrations
│   ├── stream/                  # Playback negotiation, HMAC-signed URLs, FFmpeg HLS transcoder, SRT/ASS→WebVTT
│   ├── together/                # Watch Together: in-memory synced-playback rooms (shared timeline, readiness barrier)
│   ├── version/                 # Build-time Version, Commit, BuildDate (-ldflags)
│   └── web/                     # Static SPA handler serving LUNE_WEB_DIR
├── web/                         # React 19 + TS + Vite 6 + Tailwind v4 web client (see web/AGENTS.md)
├── docs/architecture/           # Deep reference docs: server.md, web.md (read on demand)
├── deploy/                      # docker-compose.yml, PUID/PGID docker-entrypoint.sh, crowdsec/ parsers & scenarios
├── .github/workflows/           # ci.yml (Go + Web), edge.yml (:edge on main), release-please.yml + release.yml (stable/beta releases)
└── Dockerfile                   # Native cross-compile (Node 22 web-builder + Go builder) + Debian trixie-slim runtime
```

---

## Core Invariants

1. **Zero-CGO, Single-Container:** Backend compiles with `CGO_ENABLED=0` (`modernc.org/sqlite`); `web/` compiles to static files in `web/dist/` with no Node.js runtime in production.
2. **Contract-First API:** Register JSON routes through `huma/v2` on `chi` so `/openapi.json` stays canonical. Update `web/src/lib/api.ts` in the same PR when adding or modifying endpoints/DTOs.
3. **Signed Media Delivery:** Playback negotiates via `POST /api/v1/items/{id}/playback` and streams through short-lived HMAC-SHA256 URLs (`/stream/direct/*`, `/stream/hls/*`, `/stream/sub/*`)—never put cookies or Bearer tokens in media URLs.
4. **Security & Trust Boundaries:** `X-Forwarded-For` is ignored unless peer matches `LUNE_TRUSTED_PROXIES`. Cookie-authenticated mutations enforce same-origin CSRF checks (`web/vite.config.ts` keeps `changeOrigin: false` for this reason). Library ACLs and `max_content_rating` apply on every catalog, search, artwork, and playback query.
5. **SQLite Split Pools & Migrations:** One `IMMEDIATE` writer connection + `query_only` readers; add schema changes as sequential embedded SQL files in `internal/store/migrations/`.
6. **Release Channels:** Every push to `main` (non-doc changes) publishes `:edge` via `.github/workflows/edge.yml`. Stable releases (`vX.Y.Z` → `:latest`) come only from merging the release-please PR (`release-please.yml` calls `release.yml`); betas (`vX.Y.Z-beta.N` → `:beta`) are cut by hand from `release.yml`. PR titles must be conventional commits, and upgrade notes go in the PR description. See [`RELEASING.md`](RELEASING.md).

---

## Build, Test & Dev Commands

While iterating, test only what changed. Go caches results for packages whose code and dependencies didn't change, so a plain `./...` run is cheap after the first one:

```bash
gofmt -l $(git ls-files '*.go')          # must print nothing
go vet ./...
go test ./internal/<pkg>/...             # packages you touched; or ./... (cached)
npm --prefix web run build               # tsc -b && vite build, when web/ changed
npm --prefix web test                    # node --test web/test (pure helpers), when web/src/lib changed
```

- Add `-race` to the affected packages when a change touches goroutines, channels, locks or shared state (e.g. `stream`, `together`, `events`, `edge`, store connection pools).
- Run `npm --prefix web ci` only when `web/node_modules` is missing or `web/package-lock.json` changed.
- CI (`.github/workflows/ci.yml`) runs the full `go test -race -count=1 ./...` and `CGO_ENABLED=0 go build -trimpath -o /tmp/lune ./cmd/lune` on every PR. Run those locally only to reproduce a CI failure or for wide-reaching concurrency changes.

Local development:

```bash
go run ./cmd/lune                        # API + edge on http://localhost:5863
npm --prefix web run dev                 # Vite dev server on http://localhost:5173 (proxies to :5863)
# Or serve built static bundle from Go:
npm --prefix web run build && LUNE_WEB_DIR=./web/dist go run ./cmd/lune
```

---

## Deep Reference Docs (Read On Demand)

- **Backend architecture, env vars, migrations, streaming & metadata details:** [`docs/architecture/server.md`](docs/architecture/server.md)
- **Web client architecture, views, player, caching & visual design rules:** [`docs/architecture/web.md`](docs/architecture/web.md) and [`web/AGENTS.md`](web/AGENTS.md)
