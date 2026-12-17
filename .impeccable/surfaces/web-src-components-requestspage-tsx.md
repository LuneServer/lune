---
version: 1
slug: "web-src-components-requestspage-tsx"
primary_target: "web/src/components/RequestsPage.tsx"
related_targets: ["web/src/components/RequestConfirmDialog.tsx","web/src/components/WatchTogetherJoin.tsx","web/src/components/WatchTogetherPeople.tsx"]
---

# Watch Together and Requests

Scope: Watch Together landing and management (`WatchTogetherJoin.tsx`, `WatchTogetherPeople.tsx`, and its route in `App.tsx`) and Media Requests (`RequestsPage.tsx`, `RequestConfirmDialog.tsx`). Mode: Operate for Watch Together; Experience (Discover) + Operate (request queue) for Requests. Audience: household viewers joining/managing Watch Together rooms and discovering/requesting new titles; server admins approving or declining requests.

Job:
- **Watch Together:** enter a 6-character room code or accept a waiting invite in one tap, control who can invite you, and manage your favourite people and saved groups without admin-form clutter.
- **Requests:** browse and filter TMDB Discover in the same screen-lit room as Home and Library (replacing the Seerr-style native `<select>` dropdown wall), request a title through a calm confirmation sheet, and track or review requests.

Constraints: keep every existing function (auto-join on invite links `/together/CODE`, pending invites Join/Decline, invite policy radio group, add person by username, favourite star toggle, create/edit/delete groups up to 15 members; Discover tabs Trending/Movies/TV/Anime, search, sort, genre, year/custom date range + presets, min score, language, availability filter, poster/list toggle, infinite scroll with retry, RequestConfirmDialog with focus trap, My Requests cancel, All Requests admin approve/decline with optional note). DESIGN.md governs tokens and rules.

## Direction contract

THESIS: Bring Watch Together and Requests into Lune's screen-lit room: Watch Together becomes a calm two-column opaque-surface workspace with pill actions and zero uppercase section kickers; Requests replaces its native dropdown row and grey-boxed cards with Library's ambient wash, one-tap genre chip row, glass Filters sheet, and borderless posters.

OWN-WORLD: Lune's screen-lit room (`DESIGN.md`): 44px tight bold display page titles (`-0.04em`), opaque `bg-surface` `rounded-[24px]` panels on flat canvas (Watch Together and Requests queues), blurred-poster `Ambient` wash behind Requests Discover with `lune-glass` floating controls (`BAR_PILL` Sort/Filters/tabs) over the wash, one solid primary pill (`bg-ink text-canvas`) per context, borderless 16px-radius `.lune-poster` cards that lift on hover, 44px modal close targets, AA-compliant `text-ink-secondary` labels, zero uppercase kickers above headings, and Lunar Blue reserved strictly for active `Processing` status (never Anime badges or `Approved`).

STORY: On Watch Together, a viewer immediately sees waiting invites or drops in a 6-character room code and presses Join room, while people/groups sit cleanly alongside. On Requests, a viewer sweeps across borderless posters tinted by the artwork, narrows with one-tap genre chips or the Filters sheet, clicks any title to review and press Request in a clean sheet, and tracks status under My Requests / All Requests.

FIRST VIEWPORT:
- **Watch Together:** 44px "Watch Together" heading + subtitle top-left; two-column `rounded-[24px]` opaque `bg-surface` layout below—Pending Invites (when any) and Join a room + invite policy on the left, People & Groups on the right.
- **Requests:** 44px "Requests" heading + subtitle top-left; glass `Discover / My Requests / All Requests` pill tablist top-right; pill search + category switch + Sort/Filters pills below, one-tap genre chip row, and borderless Discover posters tinting the ambient wash.

FORM: seed: none (pinned) — user plan (2026-12-15): "Layout option rounds (three sketches) only for the detail pages, the library and the player. Other pages get the Home look applied directly."

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
