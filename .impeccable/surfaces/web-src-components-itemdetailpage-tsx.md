---
version: 1
slug: "web-src-components-itemdetailpage-tsx"
primary_target: "web/src/components/ItemDetailPage.tsx"
related_targets: ["web/src/components/SeriesDetailPage.tsx"]
---

# Film and series pages

Scope: the title pages, film/episode (ItemDetailPage) and series (SeriesDetailPage). One layout; series adds seasons and episodes. Mode: Experience. Audience: viewers first (household members choosing what to watch), admins second (edit, identify, images live behind one admin menu).

Job: decide and press play. Watch Together and Watchlist stay prominent beside Play. Wrong if: too much scrolling, or it looks unlike Home.

Constraints: keep every existing function (versions, audio/subtitle pick, mark watched, favourite, collections, similar titles, cast, media info, admin editor/identify/images, prev/next episode, specials). Library ACLs and ratings unchanged. Signed media URLs untouched. Lives inside the floating glass left rail shell; DESIGN.md governs tokens and rules.

## Direction contract

THESIS: The title page is one big picture you decide from, then a single tabbed panel instead of a long scroll. It refuses the category default of hero-then-endless-sections (cast row, similar row, details block, media info) stacked down the page.

OWN-WORLD: Lune's screen-lit room: the title's own artwork fills the window behind the glass rail, graded by an eased left-and-bottom scrim into the page canvas, with the blurred-artwork ambient wash continuing below. Silver type, tight bold display. One white pill (Play/Resume with progress), glass pills for Watch Together, Watchlist and More. A glass segmented tab switch (white active segment) and 20px-radius 16:9 episode cards with progress bars.

STORY: The viewer sees what this is, why it's here for them (resume point, next episode, rating), and presses Resume or Play, or starts Watch Together, or adds it to their Watchlist. If unsure, they flick tabs: Episodes (series/episode), Cast & crew, More like this, Details (synopsis facts, versions, audio/subtitles, media info). Nothing repeats between hero and tabs.

FIRST VIEWPORT: Artwork full-bleed over the top ~70% of the window (behind the rail). Back pill top-left. Title at ~96px bold lower-left, meta line (rating, year, seasons/runtime, genres, age rating), two-to-three-line synopsis, then the action row: white Resume/Play pill with progress bar, glass Watch Together, glass Watchlist, glass More (…). At the fold: glass tab switch on the left, season picker pill on the right, the first row of episode cards peeking (watched ones dimmed, "Up next" tagged).

FORM: Big picture, tabs below; position 3 of 7 grounded structures (dealt index 3). seed:4fd48e118f7dd22b

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
