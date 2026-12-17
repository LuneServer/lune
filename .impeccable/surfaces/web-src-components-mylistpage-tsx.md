---
version: 1
slug: "web-src-components-mylistpage-tsx"
primary_target: "web/src/components/MyListPage.tsx"
related_targets: ["web/src/components/CollectionsPage.tsx","web/src/components/CollectionDetailPage.tsx","web/src/components/WatchInsights.tsx","web/src/components/InsightsDetail.tsx"]
---

# My List, Collections, and History

Scope: My List (`MyListPage.tsx`), Collections and Collection Detail (`CollectionsPage.tsx`, `CollectionDetailPage.tsx`), and personal Watch History & Insights (`WatchInsights.tsx`, `InsightsDetail.tsx`, and their routes in `App.tsx`). Mode: Experience for My List and Collections; Operate for personal History & Insights. Audience: household viewers picking from saved lists, browsing curated collections, or reviewing their own watch history and habits.

Job:
- **My List:** pick what to watch next from Watchlist or revisit Favorites, without losing the calm picture-led feel of Home.
- **Collections:** browse grouped franchises/collections as tactile stacks of artwork, and enter any collection through the same cinema-dark hero stage as film and series pages.
- **History:** review personal watch insights and playback sessions in Lune's obsidian-and-silver grammar—readable, restrained, and free of dashboard clutter or decorative Lunar Blue.

Constraints: keep every existing function (Watchlist/Favorites tabs, poster/list toggle, quick remove, Collection search/create/edit/add/reorder/delete for admins, History date ranges, custom dates, search, filter sheet, charts, heatmap, most watched, drill-downs to title/user insights, pagination, and shared Console › Insights compatibility). History stays its own page separate from My List. DESIGN.md governs tokens and rules.

## Direction contract

THESIS: Extend Lune's screen-lit room across My List, Collections, and personal History: artwork tints the canvas, borderless posters and stacked collection covers replace grey boxes, Collection Detail shares the cinema hero stage, and History distills personal insights into quiet silver-on-obsidian surfaces without decorative telemetry blue or form-box clutter.

OWN-WORLD: Lune's screen-lit room (`DESIGN.md`): blurred poster/backdrop ambient wash under a translucent floating glass rail; bold tight display headings (34px–44px, `-0.04em`), neutral lunar silver and muted slate type, glass only for floating controls and switches over the ambient wash (`lune-glass`), opaque `bg-surface` sheets (`rounded-[24px]`) for modals and content panels on canvas, one white primary pill per context, borderless 16px-radius posters with lift-on-hover, and adaptive silver ink bars/heatmaps in History (never decorative Lunar Blue).

STORY: The viewer opens My List to pick tonight's watch from Watchlist or Favorites (with one-tap "Pick one" or quick removal), opens Collections to see franchises as stacked covers and jump straight into playing or browsing a collection, and opens History to understand when, how much, and what they've watched with zero admin-dashboard noise.

FIRST VIEWPORT:
- **My List:** 44px "My List" heading + saved count top-left; glass Watchlist/Favorites pill switch, "Pick one" and poster/list switch top-right; borderless poster grid below tinting the ambient wash on hover.
- **Collections:** 44px "Collections" heading + count top-left; pill filter + white "New Collection" pill (admin) top-right; borderless stacked poster covers tinting the ambient wash on hover.
- **Collection Detail:** full-bleed `DetailHero` artwork running under the glass rail, large display title, concise MetaLine (count, year span, runtime), 3-line synopsis, one white Play pill + glass admin controls, and borderless poster grid below.
- **History:** 44px "History" heading + glass range switch (7d / 30d / 1y / All / Custom) top-right, quiet key numbers strip (no boxed icon-tile grid), pill search + glass Filters chip sheet, adaptive silver charts/heatmap/top-titles panels, and clean hairline session rows.

FORM: seed: none (pinned) — user plan (2026-12-15): "Layout option rounds (three sketches) only for the detail pages, the library and the player. Other pages get the Home look applied directly."

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
