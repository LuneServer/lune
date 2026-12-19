# AGENTS.md — `web/` (Lune Web Client & Admin Console)

Official React 19 + TypeScript (`strict: true`) + Vite 6 + Tailwind CSS v4 web client for Lune. See root [`../AGENTS.md`](../AGENTS.md) for git/worktree workflow and backend details, and [`../docs/architecture/web.md`](../docs/architecture/web.md) for deep component, caching, and playback architecture.

---

## Core Invariants

1. **Static SPA Only:** No Node.js runtime in production. Everything compiles to `web/dist/` and is served same-origin by `lune`'s `internal/web` handler alongside `/api/*` and `/stream/*`.
2. **Strict CSP & CSRF:** Keep anti-FOUC theme bootstrap in external `public/theme-init.js` (`script-src 'self'`). Keep `changeOrigin: false` in `vite.config.ts` so cookie-authenticated mutations pass Lune's Origin/Host CSRF check in dev.
3. **Brand & Theme Parity:** Design tokens (`src/tokens.css`) and marks (`public/lune-mark*.svg`, `public/favicon.svg`) sync from `../lune-brand`. Support Dark, Light, and Auto themes; **video playback (`TheaterPlayer.tsx`) is always cinema-dark**. Monochrome chrome, artwork-first color; Lunar Blue (`#64D2FF` dark / `#0071E3` light) is reserved for restrained telemetry.
4. **API Alignment:** All backend types and fetch calls live in `src/lib/api.ts` (matching `lune`'s `/openapi.json`). Update backend and `src/lib/api.ts` together in the same PR.
5. **Client State & Caching:** Use `src/lib/cache.ts` (SWR cache with epoch invalidation) and `src/lib/events.ts` (SSE `GET /api/v1/events`) to keep views fresh; clear caches on sign-out and profile switch.

---

## Commands

```bash
npm --prefix web ci
npm --prefix web run dev     # Vite on http://localhost:5173 (proxies /api, /stream to :5863)
npm --prefix web run build   # tsc -b && vite build -> web/dist/
npm --prefix web test        # node --test test/*.test.ts (pure helpers in src/lib)
```
