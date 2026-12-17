---
version: 1
slug: "web-src-components-home-homestage-tsx"
primary_target: "web/src/components/home/HomeStage.tsx"
related_targets: ["web/src/App.tsx","web/src/components/home/HomeDiscovery.tsx","web/src/components/shell/AppSidebar.tsx","web/src/components/shell/MobileNav.tsx"]
---

# Home (web) surface brief

- **Scope:** the signed-in Home view of the web client (`web/src/components/home/HomeStage.tsx`, wired in `App.tsx`); rows below the stage keep their existing components. The shell's floating glass rail (`AppSidebar.tsx`) and floating phone tab bar (`MobileNav.tsx`) ship with it and apply on every page.
- **Mode:** Experience. The media leads; chrome recedes.
- **Audience:** household viewers first (non-technical family), the server owner second.
- **Job:** adapt to the person. Resume when something is in progress, otherwise lead with what's new on the server, then their list.
- **Content (confirmed):** Continue Watching + Next Up, new on the server, My List + arrived requests, Watch Together + picks. Requests and Watch Together are not on the stage yet (open decision below).
- **Wrong if:** it feels like a dashboard (stats, counts, server telemetry on the viewer's Home).
- **Constraints:** artwork carries the colour; white primary actions; no telemetry blue on Home; player stays cinema-dark; existing light theme supported.
- **Open decisions:** canvas token lift in `lune-brand` (currently only Home is tinted); a Together segment once invites carry artwork; arrived-request cards once the API exposes them on Home.

## Direction contract

- **THESIS:** Home is one big shelf you flick through, and the page takes the colour of whatever is in front of you. It refuses the category default of a static hero over a stack of identical poster rows, and the one-solid-black canvas.
- **OWN-WORLD:** Apple-style dark material: the focused artwork blurred into an ambient wash behind the whole view, a floating glass sidebar rail inset from the window edges (and a floating glass tab-bar pill on phones) that lets it through, glass only on controls that sit over pictures (arrows, Details, remove), white pill primary actions, SF Pro/Inter at bold display weights with tight tracking, 28px card radii.
- **STORY:** A viewer sees a greeting and their Continue Watching / Next Up queue as the carousel, the most recent at full size; they press Resume or Play, or flick sideways through the rest. Below, Trending this week (titles on the server, when Requests is on) offers something new, then My Watchlist and Recently Added per library. Nothing appears twice. With nothing in progress, the carousel shows the unwatched picks instead.
- **FIRST VIEWPORT:** Greeting top-left; a centred 16:9 card at min(900px, 64% of the column) with title, reason-first meta line and Resume/Play + Details at its lower left; neighbours at 60% scale turned 18deg away on both sides (looping), glass arrows on the card edges, page dots under it; the next row's heading starts above the fold on desktop.
- **FORM:** One big shelf (dealt lead), position 5 of 7 grounded structures. seed:47a39fd2b2c64f57
- **FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

## Decisions (2026-12-15)

- Carousel = the whole Continue Watching / Next Up queue (up to 12), remove (X) on the card; the separate Continue Watching row is gone.
- Empty queue (new account, Kids profile): carousel falls back to top-rated unwatched films, then newest arrivals.
- Rows below, in order: Trending this week (TMDB trending ∩ library, only when Requests is on and the profile may request, never Kids), My Watchlist, Recently Added per library. Each row excludes titles shown above it.
- The user preferred Trending over a "Not watched yet" row, so that row was dropped; top-rated unwatched films remain only as the carousel's empty-queue fallback.
- The For You / New / My List tabs were dropped.
