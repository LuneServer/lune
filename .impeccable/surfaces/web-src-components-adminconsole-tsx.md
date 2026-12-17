---
version: 1
slug: "web-src-components-adminconsole-tsx"
primary_target: "web/src/components/AdminConsole.tsx"
related_targets: ["web/src/components/console/ConsoleOverview.tsx","web/src/components/console/ConsoleLibraries.tsx","web/src/components/console/ConsoleUsers.tsx","web/src/components/console/ConsoleNetwork.tsx","web/src/components/console/ConsoleMaintenance.tsx","web/src/components/console/ConsoleNotifications.tsx","web/src/components/console/ConsoleRequests.tsx","web/src/components/console/ConsolePlayback.tsx"]
---

# Admin Console

Scope: every Console section (Overview, Libraries, Requests, Users, Invites, Playback + Watch Together, Network, Notifications + API keys, Maintenance, Activity & Security) and the Console shell in AdminConsole.tsx. Insights reuses the already-finished History/WatchInsights surface. Mode: Operate. Audience: the household's admin (the self-hoster), usually on a laptop, occasionally a phone, checking the server is fine or changing one setting.

Job: see at a glance whether the server is healthy and who is watching, then change a setting without hunting. Wrong if: it looks like a generic admin template (boxed card grids, uppercase eyebrows, tiny square buttons), or like a different app from the rest of Lune.

Constraints: keep every existing function, field, validation and API call; no server or API changes; the console sections stay in the app's left glass rail (phones: the horizontal section strip). DESIGN.md governs tokens and rules: no glass on content panels, Lunar Blue only for live server activity, no eyebrows.

## Direction contract

THESIS: The Console is the server's back room under the same light as the rest of Lune: one calm column, a big section heading, and settings laid out as grouped rows (title and explanation on the left, the control on the right), exactly like Settings. The live state (streams, scans) is the only colour. It refuses the admin-template default of card grids with uppercase captions.

OWN-WORLD: Lune's screen-lit room, Operate register. 44px bold section heading with a 15px secondary line; a round glass Refresh button. Each group is a solid rounded panel (24px radius, hairline edge) headed by a sentence-case 17px title and a one-line explanation; rows inside are divided by hairlines. Fields are 44px rounded-xl inputs and selects with a chevron; switches are the shared Switch. Primary actions are the one white pill per group; secondary actions are tonal pills; row actions are 44px tonal pills or round icon buttons. Tags are small sentence-case tonal labels. Status uses the healthy / warning / danger tokens as a dot plus text; Lunar Blue marks only things happening now.

STORY: The admin opens Console and the Overview answers "is everything fine?" in one line: server status, uptime, version. Then who's watching now, alerts that need attention, the week in numbers, recent activity. They jump to Libraries, scan one, add a folder; to Users, add a family member; to Network, check HTTPS. Every section reads the same way, so nothing has to be learnt twice.

FIRST VIEWPORT: Section heading and line top-left, Refresh top-right; the first group immediately below. Overview: a status headline row (healthy dot, uptime, version, catalogue counts) above the Now playing group.

FORM: seed: none (pinned) — user plan (2026-12-15): "Layout option rounds (three sketches) only for the detail pages, the library and the player. Other pages get the Home look applied directly."

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
