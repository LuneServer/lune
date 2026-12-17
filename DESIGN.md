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

<!-- impeccable:design-map -->
Name: Lune
Colors: primary: pure-white #ffffff; tertiary: lunar-blue #64d2ff; neutral: obsidian-canvas #09090b; primary: pill-hover #e5e5ea; primary: pill-ink #0c0d12; tertiary: healthy-green #30d158 (light #157a37) (+9 more in the sidecar)
Fonts: -apple-system (display, page-title, headline, title, panel-title, button, body, label)
Type sizes: display 54px, page-title 44px, headline 32px, title 18px, panel-title 17px, button 15px, body 14px, label 11px
Spacing: rail-inset 12px, gutter-phone 16px, gutter-tablet 24px, gutter-desktop 48px, row-gap 40px, page-max 1600px
Radius: chip 4px, control 12px, poster 16px, still 20px, sheet 24px, rail 26px, card 28px, pill 9999px
North Star: "The Screen-Lit Room"
Rules:
- The Artwork Leads Rule. The chrome never adds colour.
- The Live Blue Rule. Lunar Blue means "something is happening on the server right now".
- The Tight Display Rule. Anything 26px or larger is bold with negative tracking between -0.025em and -0.04em; nothing under 18px is tracked tighter than -0.02em.
- The Descender Room Rule. A clamped display title at line-height 1.04 to 1.06 carries 0.16em of bottom padding.
- The Glass Over Pictures Rule. Glass only on floating chrome (rail, tab pill, menus, popovers, save bar) and controls over pictures, video or the wash.
- The One White Pill Rule. One white pill per context.
- The Quiet Size, Full Reach Rule. Controls drawn under 44px carry `.lune-hit`, a centred max(100%, 44px) touch area.
- (+6 more)
Elevation:
- Stage card: 0 28px 60px -18px rgba(0, 0, 0, 0.55)
- Poster card: 0 14px 28px -16px rgba(0, 0, 0, 0.60), hover 0 22px 36px -16px rgba(0, 0, 0, 0.70)
- Control glass: inset 0 1px 0 tone/12%, 0 8px 24px -10px rgba(0, 0, 0, 0.35)
- Navigation glass: inset 0 1px 0 tone/10%, 0 18px 40px -16px rgba(0, 0, 0, 0.50)
- Popover: inset 0 1px 0 tone/12%, 0 20px 48px -16px rgba(0, 0, 0, 0.55)
Motion:
- Ambient: layer stack, each layer fades in over 700ms cubic-bezier(0.4, 0, 0.2, 1); layers beneath drop on its transitionend
- Preview art: crossfade 650ms, leaving layer delayed 160ms; 200ms under reduced motion
- Stage: cubic-bezier(0.22, 1, 0.36, 1), cards 620ms, copy settle 520ms after 140ms
Don't:
- Don't add a top navigation bar at any width; the phone header carries only the mark, notifications and account.
- Don't leave a picture-led viewer page on flat canvas with a static hero over identical poster rows.
- Don't put glass on content panels, cards or form fields sitting on canvas.
- Don't use Lunar Blue, or any hue, decoratively; it marks live server activity only and never appears in static viewer content.
- Don't put stats, counts or server telemetry on viewer surfaces; they belong in the Console.
- Don't use uppercase tracked labels as kickers or eyebrows above headings; they are reserved for group headers inside the rail, sheets, menus and modal sections.
- Don't use gradient text, or nest a card inside a card.
- Don't lay Console facts out as a grid of boxed tiles, or use a checkbox for a yes/no setting.
- Don't merge History into My List; History is personal watch insights, My List is the future watch queue.
- Don't dim neighbour pictures in light mode; keep them at full brightness and 85% opacity.
- Don't ask "Are you sure?" for something Undo can reverse.
- Don't load fonts or images from third parties; Inter is bundled and artwork comes from the server.
Components (20): Buttons, Chips & Tabs, Rating & Spec Chips, Navigation, Library Preview, Settings Panels, Player, Feedback, Named Rules, Primary Pill, Glass Button, Glass Icon Button, Tonal Pill, Stage Card, Settings Panel, Navigation Rail, Phone Tab Pill, Undo Toast, Page Dots, Shelf
Full: .impeccable/design-full.md, a local Impeccable working file that is not committed (read a section when you need its detail)
