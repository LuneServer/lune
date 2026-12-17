---
name: Lune
description: Self-hosted media server whose web client lets the artwork carry the colour while floating glass chrome stays out of its way.
colors:
  obsidian-canvas: "#09090b"
  graphite-surface: "#141417"
  charcoal-elevated: "#1e1e22"
  lunar-silver: "#f5f5f7"
  silver-muted: "#a1a1a6"
  silver-subtle: "#7c7c82"
  pure-white: "#ffffff"
  pill-hover: "#e5e5ea"
  pill-ink: "#0c0d12"
  daylight-ink: "#1d1d1f"
  scrim-ink: "#06070e"
  lunar-blue: "#64d2ff"
  healthy-green: "#30d158"
  warning-amber: "#f5c451"
  danger-coral: "#ff6961"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "54px"
    fontWeight: 700
    lineHeight: 1.04
    letterSpacing: "-0.035em"
  page-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "44px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "32px"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.55
    letterSpacing: "-0.02em"
  panel-title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  button:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.43
    fontFeature: "'cv02', 'cv03', 'cv04', 'cv11'"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'Segoe UI', system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.45
    letterSpacing: "0.06em"
rounded:
  chip: "4px"
  control: "12px"
  poster: "16px"
  still: "20px"
  sheet: "24px"
  rail: "26px"
  card: "28px"
  pill: "9999px"
spacing:
  rail-inset: "12px"
  gutter-phone: "16px"
  gutter-tablet: "24px"
  gutter-desktop: "48px"
  row-gap: "40px"
  page-max: "1600px"
components:
  button-primary:
    backgroundColor: "{colors.pure-white}"
    textColor: "{colors.pill-ink}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    height: "48px"
    padding: "0 24px 0 20px"
  button-primary-hover:
    backgroundColor: "{colors.pill-hover}"
  button-glass:
    backgroundColor: "rgba(20, 20, 23, 0.42)"
    textColor: "{colors.lunar-silver}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    height: "48px"
    padding: "0 20px"
  button-glass-icon:
    backgroundColor: "rgba(20, 20, 23, 0.42)"
    textColor: "{colors.lunar-silver}"
    rounded: "{rounded.pill}"
    size: "44px"
  button-tonal:
    backgroundColor: "rgba(255, 255, 255, 0.08)"
    textColor: "{colors.lunar-silver}"
    rounded: "{rounded.pill}"
    height: "44px"
    padding: "0 16px"
  button-tonal-hover:
    backgroundColor: "rgba(255, 255, 255, 0.14)"
  stage-card:
    backgroundColor: "{colors.charcoal-elevated}"
    textColor: "{colors.lunar-silver}"
    typography: "{typography.display}"
    rounded: "{rounded.card}"
    width: "min(900px, 64cqw)"
  nav-rail:
    backgroundColor: "rgba(20, 20, 23, 0.58)"
    rounded: "{rounded.rail}"
    width: "256px"
    padding: "16px 12px"
  nav-item:
    textColor: "{colors.silver-muted}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    height: "40px"
    padding: "0 12px"
  nav-item-active:
    backgroundColor: "rgba(255, 255, 255, 0.12)"
    textColor: "{colors.lunar-silver}"
  tab-bar:
    backgroundColor: "rgba(20, 20, 23, 0.58)"
    rounded: "{rounded.pill}"
    height: "64px"
    padding: "6px"
  toast-undo:
    backgroundColor: "rgba(20, 20, 23, 0.58)"
    textColor: "{colors.lunar-silver}"
    typography: "{typography.body}"
    rounded: "{rounded.pill}"
    height: "48px"
    padding: "0 6px 0 20px"
  preview-card:
    backgroundColor: "rgba(20, 20, 23, 0.42)"
    textColor: "{colors.lunar-silver}"
    rounded: "{rounded.card}"
  panel:
    backgroundColor: "{colors.graphite-surface}"
    textColor: "{colors.lunar-silver}"
    typography: "{typography.panel-title}"
    rounded: "{rounded.sheet}"
    padding: "24px"
  switch:
    backgroundColor: "{colors.pure-white}"
    rounded: "{rounded.pill}"
    width: "44px"
    height: "24px"
  switch-off:
    backgroundColor: "rgba(255, 255, 255, 0.20)"
  save-bar:
    backgroundColor: "rgba(20, 20, 23, 0.42)"
    textColor: "{colors.silver-muted}"
    rounded: "{rounded.pill}"
    padding: "6px 6px 6px 20px"
---

# Design System: Lune

## Overview

**Creative North Star: "The Screen-Lit Room"**

Lune is a dark room lit by whatever is on the screen. The picture in front of you is the only source of colour; everything else is glass, silver type and shadow that takes its tint from the picture. Home proves the idea: the focused artwork is blurred far past recognition into an ambient wash behind the whole view, so the page turns amber, teal or violet with each flick of the shelf, and the floating glass rail lets that light through. Every viewer surface in the app inherits this: detail pages, libraries, My List, History, Collections, Watch Together, Requests, the theater player, sign-in, Settings, menus, sheets and modals all sit in the same room, and the Console keeps the same materials at a denser setting.

The material is Apple-style dark glass, used with restraint. Chrome floats: a glass rail inset from the window edges on tablets and desktops, a glass tab pill floating above the home indicator on phones, glass menus and popovers, and in the Console a glass save bar that floats at the foot of the form. Controls that sit on top of a picture are glass; content sitting on canvas uses opaque Graphite surfaces; featured artwork sits at large radii with soft deep shadows. The primary action is a white pill, one per context. Type is SF Pro (Inter where SF is unavailable, bundled locally) at bold display weights with tight tracking, in sentence case. Motion is a decelerating glide that makes a flick read as the card moving, never as text sliding, and pictures dissolve colour into colour rather than cutting.

This world rejects the category default: a static hero bolted over a stack of identical poster rows on one solid black canvas, a top navigation bar (tried on this build and rejected), dashboard furniture (stats, counts, telemetry) on viewer surfaces, admin-template tile grids and uppercase captions in the Console, and colour added by the chrome.

**Key Characteristics:**
- Artwork carries the colour; the chrome is neutral silver and glass.
- Floating glass navigation: left rail from md, bottom tab pill below md.
- Ambient wash of the focused artwork behind picture-led views, veiled for contrast, cross-fading layer over layer.
- Glass only for floating chrome (rail, tab pill, menus and popovers, the Console save bar) and for controls over pictures, video or the wash; opaque `bg-surface` on canvas.
- One white pill primary action per context; Details and secondary actions are glass or tonal.
- 28px featured card radii, 20px stills, 16px poster radii, deep soft shadows, receding neighbours.
- SF Pro / Inter, bold, tight negative tracking at display sizes; sentence-case labels.
- Nothing appears twice on a page.
- Undo, not confirm, for reversible removals; reduced motion respected.
- 44px minimum targets.

## Colors

A neutral obsidian-and-silver palette that deliberately has no brand hue, so the artwork supplies every colour on screen; the only saturated tokens are functional status signals.

### Primary
- **Pure White** (#ffffff): the primary pill's fill wherever it sits on artwork, in both themes. Also the app accent on dark canvas (the Console's Save pill, the Switch's on track, the active segment of a view toggle); light theme swaps the accent to Daylight Ink.
- **Pill Hover** (#e5e5ea): the white pill's hover fill.
- **Pill Ink** (#0c0d12): label, icon and resume-progress colour inside the white pill, and the label on danger fills in dark theme.

### Neutral
- **Obsidian Canvas** (#09090b): the dark canvas under everything, and under the ambient wash. Light theme swaps to #f5f5f7. Console text fields fill with canvas so they read as wells inside a Graphite panel.
- **Graphite Surface** (#141417): the base mixed into glass (42% for control glass, 58% for navigation glass, 84% for popovers) and the fill of opaque panels, sheets and modals. Light theme: #ffffff.
- **Charcoal Elevated** (#1e1e22): the stage card's fill before artwork loads and behind the Lune placeholder mark. Light theme: #e8e8ed.
- **Lunar Silver** (#f5f5f7): primary text and active nav labels on dark. Copy on artwork is always this, whatever the app theme.
- **Silver Muted** (#a1a1a6): secondary text, inactive nav labels and icons, readable placeholders and deltas, Console `dt` labels. Light theme: #515154.
- **Silver Subtle** (#7c7c82): muted captions, nav group labels, meta-line separators. Light theme: #6e6e73.
- **Daylight Ink** (#1d1d1f): light-theme primary text and accent, and the light-theme tone mixed into hairlines and fills.
- **Scrim Ink** (#06070e): the near-black, faintly blue base of the eased scrims laid over artwork under copy.

Hairlines, fills and focus rings are the adaptive tone (#ffffff on dark, #1d1d1f on light) at low alpha: 5% to 8% resting fill on tonal controls, 6% hover fill, 8% hairline and panel edge, 12% active fill and control glass inner highlight, 14% glass border and tonal hover, 20% Switch off track, 55% focus ring (`--lune-border-focus`).

### Tertiary (functional only)
- **Lunar Blue** (#64d2ff; light #0071e3): telemetry and live status only: a library scanning, live Watch Together invites and sync, active streams in Now playing, the `live` status dot.
- **Healthy Green** (#30d158; light #157a37), **Warning Amber** (#f5c451; light #945800), **Danger Coral** (#ff6961; light #d93025): status dots, attention badges and destructive confirmation. The light values are the AA-calibrated set from lune-brand. Text on a danger fill uses `--lune-text-on-danger` (Pill Ink on dark, #ffffff on light).

### Named Rules
**The Artwork Leads Rule.** The chrome never adds colour. On a viewer surface, every hue on screen comes from a picture or from a functional status token; if a decorative tint can be removed without losing meaning, remove it.

**The Live Blue Rule.** Lunar Blue means "something is happening on the server right now". It never decorates, never fills a primary action, and never appears in static viewer content.

## Typography

**Display Font:** SF Pro Display, falling back to the bundled Inter (variable 100 to 900), then Segoe UI and system-ui.
**Body Font:** SF Pro Text with the same fallbacks; Inter's alternate glyphs (`cv02`, `cv03`, `cv04`, `cv11`) are on globally.
**Mono:** ui-monospace / SF Mono, for paths, keys and codecs in the Console and utility modals.

One family at every size, carried by weight and tracking rather than by a second face. Large type is bold and pulled tight; small type is regular or semibold at normal tracking. Every heading, label, button and tab is sentence case. Inter is bundled and served from the same origin; no font is ever fetched from a third party.

### Hierarchy
- **Display** (700, 54px at lg, 48px at sm, 30px on phones; line-height 1.04; -0.035em): the title on the focused picture (Home stage, the player's up-next card and playing title). Clamped to two lines, max 560px measure. Title-page heroes size by title length (up to 96px at xl for short titles, 56px for long ones) at -0.04em and 0.98 line-height, balanced; the library preview title is 34px (40px at 2xl, 28px beside a poster) at -0.04em and 1.06.
- **Page title** (700, 44px, 34px on phones; line-height 1 to 1.02; -0.04em): a page's own name, top left, with an optional 15px secondary line under it (Library, My List, Collections, Requests, search and Discover grids, Console sections).
- **Headline** (700, 32px, 26px on phones; line-height 1.25; -0.025em): Home's queue title ("Continue Watching" / "Start something new"), pairing and two-factor screens; 22px for dialog and lobby titles.
- **Title** (600, 18px; -0.02em): row and section headings ("Trending this week", "Recently Added in Anime"); a trailing chevron marks a heading that navigates.
- **Panel title** (600, 17px; -0.01em): the sentence-case title of a Console or Settings group, with a one-line 14px secondary explanation under it.
- **Button** (600, 15px): pill labels (Play, Resume, Details, View series). Tonal and bar pills use 14px semibold.
- **Body** (400, 14px; 1.43): nav labels, menu items, meta lines (tabular figures), toast copy, row descriptions (13px). The reason in a meta line ("Continue watching", "2 new episodes") is semibold primary; the rest is 80% white on artwork or secondary on canvas, separated by a muted middle dot.
- **Label** (600, 11px; 0.06em, uppercase): group headers inside the rail, sheets, menus, modal sections and player panels only ("Libraries", "Sort by", "Room code"). Phone tab labels use the same 11px size at 500 (600 when active), not uppercase.

### Named Rules
**The Tight Display Rule.** Anything 26px or larger is bold with negative tracking between -0.025em and -0.04em (-0.04em for page titles and title heroes, -0.035em for the stage and player); nothing under 18px is tracked tighter than -0.02em.

**The Descender Room Rule.** A clamped display title set at line-height 1.04 to 1.06 carries `padding-bottom: 0.16em`, so `line-clamp`'s overflow clip never shaves the descenders off its last line.

## Layout

The app is a two-part frame: a floating navigation layer and a content column. From md (768px) the rail is a sticky full-height column inset 12px from the window (88px wide icons-only at md, 256px with labels from lg at 1024px). Below md, navigation moves to a floating tab pill inset 16px from the sides and 10px above the safe-area inset, and content pads its bottom by 5.25rem plus the inset so nothing hides under it. A slim, non-navigational phone header (56px) carries only the mark, notifications and the account avatar.

The content column centres at a 1600px maximum with gutters of 16px (phones), 24px (sm) and 48px (lg). Rows stack 40px apart. Picture-led showpieces (the Home stage, title heroes) break out of the column and run under both window edges, fading out over 56px (14px on phones) with a mask rather than being cut.

The Home stage is the reference composition: a centred 16:9 card at `min(900px, 64%)` of the column (76% below 900px; full width minus 64px and a taller 1.18 ratio on phones so copy has room), neighbours at 60% scale turned 18deg away, a looping order, page dots 20px below. On desktop the next row's heading starts above the fold.

- **Title pages** (film, episode, series, collection): the artwork fills the window under the glass rail, graded by an eased left-and-bottom scrim that follows the copy column, and fades at its foot through a 64px mask into the wash. In light mode it becomes a floating 28px card beside the rail (24px on phones, inset 8px to 12px). Below it, one glass segmented tab switch heads a single tabbed panel instead of stacked sections; episode stills sit in a `minmax(240px, 1fr)` grid.
- **Library:** from xl (1280px) a viewport-locked glass preview card sits beside an independently scrolling poster wall (`minmax(116px, 1fr)`, gaps 24px by 14px), whose clipped edges dissolve over 28px; below xl the wall runs full width (`minmax(128px)`, `minmax(148px)` from sm) with no preview.
- **Grids** (My List, History, Collections, search, Discover): page title left, tools right (glass view toggle, glass Sort pill), poster wall or list beneath, a one-sentence empty state with at most one way forward.
- **Console:** one calm column. The section's page title and secondary line top left, a round glass Refresh top right, then solid panels stacked 24px apart. Sections live in the app rail from md; on phones a horizontal strip of 44px tonal pills. Long forms end in a sticky save bar 24px above the window foot (above the tab pill on phones).
- **Personal, social and utility surfaces** (Watch Together, Requests, Settings, modals) use opaque `bg-surface` panels (24px radius) on flat canvas or the wash.

Breakpoints: sm 640px, md 768px, lg 1024px, xl 1280px; the stage uses container queries at 900px and 640px.

### Named Rules
**The Nothing Twice Rule.** A title appears once per page. Each row leaves out what the showpiece and every row above it already show, and an episode counts as its series. A row that empties out is hidden, not padded.

**The Floating Chrome Rule.** Navigation never spans the window edge to edge. It floats inset, with its own radius and shadow, so the picture passes behind and around it. No top navigation bar at any width.

## Elevation & Depth

Depth comes from three layers: the veiled ambient wash at the back, opaque pictures in the middle with deep soft shadows, and glass chrome and controls in front. Shadows are long, low-opacity and pulled up (negative spread), suggesting a lit room rather than a drop shadow. Glass carries a 1px inner top highlight so its edge catches light.

**Shadow Vocabulary**
- **Stage card** (`0 28px 60px -18px rgba(0, 0, 0, 0.55)`): featured pictures.
- **Poster card** (`0 14px 28px -16px rgba(0, 0, 0, 0.60)`, lifting to `0 22px 36px -16px rgba(0, 0, 0, 0.70)` and 4px up on hover): wall and row posters.
- **Control glass** (`inset 0 1px 0 tone/12%, 0 8px 24px -10px rgba(0, 0, 0, 0.35)`): glass buttons, chips and arrows over artwork.
- **Navigation glass** (`inset 0 1px 0 tone/10%, 0 18px 40px -16px rgba(0, 0, 0, 0.50)`): the rail, the tab pill, toasts, player control clusters, and the Console save bar's float.
- **Popover** (`inset 0 1px 0 tone/12%, 0 20px 48px -16px rgba(0, 0, 0, 0.55)`; light `inset 0 1px 0 rgba(255,255,255,0.8), 0 16px 40px -12px rgba(0,0,0,0.14)`): account and notification menus.

**Glass recipes.** Control glass: graphite surface at 42%, 1px tone/14% border, `blur(24px) saturate(1.7)`. Navigation glass: the same with the surface at 58% so labels stay legible over any artwork; detail menus and player panels use it too. Popover glass: surface at 84% (92% in light), `blur(28px) saturate(1.7)`, for menus that drop over posters. On phones the player's side panels drop their glass and become an opaque bottom sheet.

**Ambient wash.** The focused artwork at 124% size, `blur(80px) saturate(1.6)`, 85% opacity (60% in light), fixed behind the view, under a veil running from 38% to 80% canvas (55% to 90% in light). Each new picture is a layer that fades in fully opaque over 700ms `cubic-bezier(0.4, 0, 0.2, 1)` on top of what is showing; the layers beneath are removed only on its `transitionend` (at most four kept), so moving quickly blends colour into colour and never shows bare canvas.

### Named Rules
**The Glass Over Pictures Rule.** Glass exists only where chrome floats (the rail, the tab pill, menus and popovers, toasts, the Console save bar) or where a control or card sits over a picture, video, or the ambient wash (arrows, Details, chips, the library preview card, player OSD). Content panels, cards and form fields on canvas are never glass.

**The Cinema Copy Rule.** Copy that sits on artwork is always cinema-light (the dark theme scoped onto it) over an eased scrim, in both app themes. In light mode, neighbour pictures stay at full brightness and 85% opacity rather than dimming, because dimmed pictures read as milky on a light canvas.

## Shapes

Large and soft for pictures, fully round for actions, medium for list rows. Featured pictures and the library preview card take 28px corners (24px on phones); the floating rail takes 26px so it nests just inside the card language; bottom sheets, modals, player panels and opaque canvas panels take 24px corners; episode and extra stills take 20px; poster cards take 16px, with a 1px tone/10% inner edge; rows inside the rail and fields take 12px, menu rows 14px; every action, chip, toggle, tab, page dot, arrow, toast, Switch and save bar is a full pill (9999px). Small rating and technical spec badges are the 4px exception. Borders are 1px tone hairlines at 8% to 14%, never solid heavy lines.

## Components

### Buttons
Confident, round and few.
- **Primary (white pill):** pure white fill, pill ink label (`#0c0d12`) at 15px semibold, 48px tall (44px on phones), 20px leading and 24px trailing padding with an 18px filled icon. Hover to #e5e5ea. Focus: 2px focus ring offset 2px. When resuming, a 3px progress track sits inside the pill's lower edge in pill ink at 70%. One per context. On canvas (Console Save, Settings) it is the accent pill, 44px, which turns Daylight Ink in light theme.
- **Glass (secondary):** control glass, lunar silver label, same height and type as the primary; hover lifts the fill with white/20%. Used for Details, Watch Together, Watchlist and every secondary action over pictures; below sm an unlabelled one becomes a 44px circle.
- **Glass icon:** 44px (48px at sm) round, glass, 18px icon, an accessible name and title; carousel arrows sit centred on the card edges and scale 1.06 on hover; hidden on touch-only devices. Also the Console's Refresh and the "More" menu trigger.
- **Tonal pill:** tone/8% fill (14% on hover), 44px, 16px padding, 14px semibold. The secondary action on canvas (Console rows, panel headers, the phone section strip). A quiet text link (14px medium, secondary to primary on hover, 44px hit area) takes "go to section" actions.

### Chips & Tabs
- **Glass chip:** control glass, 36px, 14px medium, Back / Prev / Next and pre-play pickers on the title hero.
- **Soft chip:** 36px, tone/7% fill (13% hover), never glass, for genres, collections and external links in a title's Details tab.
- **Segmented switch:** a glass pill holding the title page's 36px tabs or the grid's 32px Posters / List toggle; the current segment is solid ink on canvas colour so it reads in both themes.
- **Bar pill:** a 40px glass pill on the tab bar's right side and grid tools (season picker, Sort with a menu).

### Rating & Spec Chips
IMDb, TMDB, Rotten Tomatoes, Metacritic, and technical badges (`4K`, `HDR`, `DUAL`) share one quiet tinted label system (4px radius, `tabular-nums` bold scores). Saturated colour stays strictly where it carries semantic meaning (fresh/rotten, Metacritic score bands).

### Navigation
- **Rail (md+):** navigation glass at 26px radius, sticky, inset 12px. Mark and name, a search field (12px radius, tone/6% fill, shortcut hint), then:
  - **Top group:** Home, My List, History, Watch Together, Collections (Watch Together shows live invite badge when active; History remains separate from My List).
  - **Libraries:** ordered Movies -> TV Shows -> Anime (alphabetical within each kind). Icons: Movies = clapperboard, TV = television, Anime = flower (not sparkles), Collections = stacked cards. Active route draws with a heavier icon weight.
  - **Discover:** Requests (when enabled).
  - **Console:** in the Console, its sections list in the rail with count badges.
  - **Footer (above a tone/8% hairline):** Console (admins), notifications, and account menu (which holds Pair a device, profile switching, theme, preferences, and sign out).
  - Items are 40px, 12px radius; inactive in silver muted with a tone/6% hover, active in lunar silver semibold on tone/12%. At md, labels hide and status shows as a dot on the icon.
- **Tab pill (below md):** navigation glass, 64px, four equal tabs (Home, Libraries, Search, My List), each a vertical icon-over-label stack; the active tab is a tone/12% pill inside the pill. Libraries opens an opaque bottom sheet with the same library ordering.
- **Menus:** detail and grid menus are navigation glass at 22px with 44px rows on touch, tightening to 36px from sm for pointer use (a deliberate density choice for pointer menus), at 14px radius, white/10% hover, an 11px group label; on phones they rise as a bottom sheet over a 40% black backdrop. Account and notification menus use popover glass.
- **Bottom sheet / Modal:** opaque `bg-surface`, 24px corners, tone/12% hairline, 50% black backdrop, body scroll locked, Escape and backdrop close, 44px close target. Utility modals (Media info, Edit metadata, Identify, Subtitles, Import watch state) group their content under 11px uppercase section labels, never nested cards.

### Library Preview
A glass card (28px) beside the wall on xl+: a 16:9 artwork tile (44% of the card, 200px to 420px) with the title set on it, dissolving into the card's own glass at its foot; with no backdrop, the poster stands at the right of the tile at 14px corners. Below it, meta, rating marks, synopsis, then one white Play/Resume, a glass Details pill and a 44px round Watchlist button. The previewed poster on the wall carries a 2.5px ring in the text colour, offset 3px. Pictures dissolve over each other (650ms, the leaving one held 160ms); the copy settles in over 380ms from 6px below.

### Settings Panels (Console, Settings)
- **Panel:** a solid Graphite panel on canvas, 24px radius, tone/8% edge, 20px padding (24px from sm), headed by a panel title, its one-line explanation, and actions on the right. Never glass, never a card inside a card.
- **Rows:** a yes/no setting is a Switch row (14px medium title and a 13px explanation left, the Switch right, 12px vertical padding); multi-selects keep checkboxes. Read-only facts are `dl` label/value rows (13px secondary `dt`, the value beside or under it in primary, tabular figures), never a grid of boxed tiles.
- **Switch:** 44px by 24px pill; on is the accent track with an on-accent knob, off is a tone/20% track with a white knob; its hit area extends 10px above and below. A loading Switch pulses with no knob so an on setting never flashes off.
- **Fields:** 44px, 12px radius, canvas fill, tone/12% border; selects in the Console carry a 16px chevron 12px from the right instead of the browser arrow.
- **Status dot:** a 10px dot in healthy, warning, danger, live (Lunar Blue) or idle (tone/30%), pulsing only when live; it always sits beside words.
- **Save bar:** one save for a long form, sticky at its foot: a control-glass pill with the navigation float shadow holding a 13px note and the 44px accent Save pill.

### Player
The theater player is cinema-dark in both themes. Its controls float as navigation-glass pill clusters (56px, 58px from sm) and 44px glass rounds; settings, episodes and Watch Together open as 24px navigation-glass panels (an opaque bottom sheet on phones); scrub previews are glass cards at 16px. The playing title and the up-next card's display title both follow the Descender Room Rule.

### Signature: The Shelf (stage carousel)
The whole queue as one row of large artwork, the focused card at full size in the centre and its neighbours receding on both sides, looping. Cards hold the picture edge to edge with a fallback chain (backdrop, poster, then the Lune mark on charcoal), never a broken image. The focused card's copy settles in after it arrives. It moves by arrows, clicking a neighbour, page dots (7px dots, the current one a 24px ink bar), arrow keys, one card per horizontal trackpad swipe, and touch swipes over 40px. It is a labelled carousel region with slides announced "n of m".

### Feedback
- **Undo toast:** navigation glass pill, 48px, centred above the tab pill on phones and 24px from the bottom on desktop, `role="status"`. Copy names the thing ("Removed **Title** from Continue Watching") and a 36px tone/12% Undo pill. The removal is applied to the view at once and sent to the server after 5 seconds, or sooner if another removal starts, the view unmounts, or the tab is hidden.
- **Empty state:** one sentence in 15px secondary and at most one action, centred, no illustration.

### Named Rules
**The One White Pill Rule.** A context has at most one white pill, and it is the thing the viewer most likely came to do (Play, Resume, View series, Save). Everything else is glass, tonal or plain.

**The Undo, Not Confirm Rule.** A reversible removal happens immediately and offers Undo for five seconds; it never asks "Are you sure?". Confirmation dialogs are reserved for actions that cannot be reversed.

**The Quiet Size, Full Reach Rule.** A control may look smaller than 44px (36px chips and tabs, 40px bar pills, 32px toggle segments), but it carries `.lune-hit`: a centred `::after` of `max(100%, 44px)` on both axes, so every touch lands on at least 44 by 44 without the control growing.

**The Dot Plus Words Rule.** Status is a coloured dot beside words; the dot alone never carries the meaning, and only the live dot is Lunar Blue.

**The Still Room Rule.** Under `prefers-reduced-motion: reduce`, cards jump instead of gliding, the ambient wash swaps instead of cross-fading, preview pictures dissolve in 200ms with no hold, copy appears without its settle movement, posters do not lift, and spinners/pulses respect `motion-safe:`. Every new motion ships with its reduced-motion branch.

## Do's and Don'ts

### Do:
- **Do** let the focused picture tint the page through the ambient wash (blur 80px, saturate 1.6, veiled 38% to 80% canvas) on picture-led views, cross-fading each layer over 700ms and removing the ones beneath only after it settles.
- **Do** float navigation: the glass rail inset 12px at 26px radius from md, the 64px glass tab pill below md.
- **Do** use control glass (42% surface, blur 24px, saturate 1.7, tone/14% border) for controls over pictures, navigation glass (58%) for chrome, and popover glass (84%) for menus over posters.
- **Do** make the primary action a white pill (#ffffff, label #0c0d12, hover #e5e5ea), one per context.
- **Do** give featured pictures 28px corners (24px on phones) and the stage card shadow.
- **Do** set titles bold with tight tracking (-0.025em to -0.04em) in SF Pro / bundled Inter, and give clamped display titles 0.16em of bottom padding.
- **Do** scope the dark theme onto any copy that sits on artwork, over an eased Scrim Ink scrim.
- **Do** filter every row against everything above it so nothing appears twice, matching episodes to their series.
- **Do** lay settings out as solid 24px panels of rows: Switch rows for yes/no, checkboxes for multi-selects, `dl` label/value rows for facts.
- **Do** keep 44px minimum interactive targets (add `.lune-hit` to anything drawn smaller) and WCAG AA (≥ 4.5:1) contrast on all readable text and placeholders, using the light status tokens (#157a37, #945800, #d93025) on light canvas.
- **Do** remove reversible things at once with a five-second Undo toast.
- **Do** give every glide (stage ease `cubic-bezier(0.22, 1, 0.36, 1)`) and every dissolve a reduced-motion branch.

### Don't:
- **Don't** add a top navigation bar at any width; the phone header carries only the mark, notifications and account.
- **Don't** leave a picture-led viewer page on flat canvas with a static hero over identical poster rows.
- **Don't** put glass on content panels, cards or form fields sitting on canvas.
- **Don't** use Lunar Blue, or any hue, decoratively; it marks live server activity only and never appears in static viewer content.
- **Don't** put stats, counts or server telemetry on viewer surfaces; they belong in the Console.
- **Don't** use uppercase tracked labels as kickers or eyebrows above headings; they are reserved for group headers inside the rail, sheets, menus and modal sections.
- **Don't** use gradient text, or nest a card inside a card.
- **Don't** lay Console facts out as a grid of boxed tiles, or use a checkbox for a yes/no setting.
- **Don't** merge History into My List; History is personal watch insights, My List is the future watch queue.
- **Don't** dim neighbour pictures in light mode; keep them at full brightness and 85% opacity.
- **Don't** ask "Are you sure?" for something Undo can reverse.
- **Don't** load fonts or images from third parties; Inter is bundled and artwork comes from the server.
