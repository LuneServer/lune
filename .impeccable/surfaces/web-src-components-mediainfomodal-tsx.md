---
version: 1
slug: "web-src-components-mediainfomodal-tsx"
primary_target: "web/src/components/MediaInfoModal.tsx"
related_targets: ["web/src/components/MetadataEditorModal.tsx","web/src/components/IdentifyModal.tsx","web/src/components/ImageEditorModal.tsx","web/src/components/SubtitleManagerModal.tsx","web/src/components/WatchStateImportModal.tsx","web/src/components/library/GridPage.tsx","web/src/App.tsx"]
---

# Utility modals and small viewer views

Scope: the six title utility modals (MediaInfoModal, MetadataEditorModal, IdentifyModal, ImageEditorModal, SubtitleManagerModal, WatchStateImportModal) and the small viewer grids in App.tsx (Search results, Recently added, Discover by genre) built on library/GridPage.tsx. Mode: Operate for the modals, Experience for the grids. Audience: the household admin fixing a title's metadata, artwork or subtitles; any household member browsing search, recent or a genre.

Job: modals finish one fix and get out of the way; grids show the matching titles as posters, the same way the library does. Wrong if: a modal looks like a generic admin form from another app, or a grid looks different from the library.

Constraints: keep every existing function (copyable file paths and stream details, metadata field edits and lock, TMDB identify search and apply, artwork pick/upload/URL, subtitle search/download/upload/delete, Plex/Jellyfin/Emby/JSON import with preview and confirm; search/recent/discover sort and poster/list views, paging). No server or API changes. DESIGN.md governs tokens and rules.

## Direction contract

THESIS: Utility modals are quiet sheets over the room, not their own world: one title-sized header, the content, and one white pill for the action that changes something. The small grids reuse the library wall so nothing feels separate.

OWN-WORLD: Lune's screen-lit room. Modals are a solid surface sheet (24px radius, hairline edge, soft drop shadow) over a blurred dimmed scrim; 44px round close button; inner groups are canvas tiles with hairline edges; labels are small sentence-case secondary text; one solid white primary pill per modal, secondary actions as glass pills; destructive actions in the danger token only on confirm. Grids: 44px bold heading with a count subtitle, glass Sort and Posters/List pills top right, the ambient wash from the first poster, boxless posters with rating captions.

STORY: The admin opens Media info from a title's menu, copies a path, closes. Or opens Identify, searches, taps the right match, applies, and the detail page updates. A family member searches "alien", sees posters ranked by match, flips to list, opens one.

FIRST VIEWPORT: Modal: title and subject at top-left, close at top-right, the primary content immediately below, the primary pill bottom-right. Grid: heading and count top-left, Sort and view toggle top-right, the poster wall filling the rest.

FORM: seed: none (pinned) — user plan (2026-12-15): "Layout option rounds (three sketches) only for the detail pages, the library and the player. Other pages get the Home look applied directly."

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
