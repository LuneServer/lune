---
version: 1
slug: "web-src-components-theaterplayer-tsx"
primary_target: "web/src/components/TheaterPlayer.tsx"
related_targets: ["web/src/components/WatchTogetherLobby.tsx","web/src/components/WatchTogetherPanel.tsx","web/src/components/WatchTogetherInvite.tsx"]
---

# Surface Brief: Theater Player & Watch Together Overlays

## 1. Purpose & Audience
Fullscreen cinema playback (`TheaterPlayer.tsx`) and in-player Watch Together overlays (`WatchTogetherLobby.tsx`, `WatchTogetherPanel.tsx`, `WatchTogetherInvite.tsx`) inside Lune's "The Screen-Lit Room" world. Primary viewer uses a desktop/laptop browser with mouse and keyboard, reaching most often for Audio & Subtitles (tracks, timing sync, SUB/DUB toggle) and Skip Intro / Up Next transitions.

## 2. Locked Direction
- **Layout:** **Twin corner capsules** (Option 2) blended with a **soft Screen-Lit Room pause synopsis** (from Option 3).
- **World:** Always dark cinema scope (`data-theme="dark"`). Zero full-width bottom slab: transport lives in a bottom-left floating `navigation-glass` capsule and quick tools (`SUB · JP`, `Watch Together`, `Audio & Subtitles`, `Episodes / Chapters`, `Settings`, `PiP`, `Fullscreen`) live in a matching bottom-right capsule above a whisper-thin edge chapter scrubber, keeping the centre channel unobstructed for dialogue subtitles.
- **Anchored popovers:** `Audio & Subtitles`, `Episodes / Chapters`, `Settings`, and `Watch Together` open as floating `24px` `navigation-glass` popovers anchored directly above the bottom-right capsule on desktop (bottom sheet on phones), with inline `±0.25s` subtitle timing nudge accessible right under Tracks.
- **Pause moment:** When paused with no popover open, a gentle cinema-light title, meta line, and synopsis settle into the lower-left (pointer-events-none so clicking resumes immediately).

## 3. Governing Rules & Tokens
- **One White Pill Rule:** One white circular Play/Pause pill in the transport capsule; one white `Skip` pill during intro/recap; one white `Play next` pill in Up Next; one white `Start` pill in Watch Together Lobby.
- **Live Blue Rule:** Lunar Blue (`#64d2ff`) strictly marks live server activity (Watch Together live indicator, live stream Mode telemetry in Stats for Nerds) — never static `SUB · JP` or subtitle toggles.
- **Glass Over Pictures Rule:** `lune-glass` (`42%` control glass, `58%` navigation glass) floats over video; error modal on dimmed backdrop uses opaque `bg-surface` (`24px` radius).
- **No uppercase kickers above headings:** Up Next and Watch Together Lobby use clean sentence-case meta lines above their display/section headings; uppercase `11px` labels stay strictly inside popover group headers.
- **Still Room Rule:** `motion-safe:animate-spin` on all loading spinners; `motion-reduce:transition-none` on pause stage fade and Up Next PiP transition.
- **Accessibility Floor:** `44px` close and icon buttons, WCAG AA contrast (`white/70+` / `text-ink-secondary` on readable labels and placeholders), WAI-ARIA `tablist` arrow-key navigation in `PanelTabs`, `text-base sm:text-sm` on Watch Together invite input, `focus-visible:ring-2` everywhere.

## 4. Non-Negotiable Functional Preservation
- Direct Play, Direct Stream, HLS.js, and Safari Native HLS negotiation & seek offset recovery.
- Segmented chapter scrub bar, trickplay sprite previews, and chapter still previews.
- Custom ASS placed cues (`PlacedCueBox`) + bottom subtitle overlay with live `subStyle` and `subOffsetSec`.
- Dual-audio anime `SUB · JP` / `DUB · EN` toggle.
- Skip Intro / Recap / Credits with auto-skip countdown ring and `Watch` cancel.
- Up Next corner PiP video shrink with countdown & dismiss.
- Stats for Nerds (`I`), keyboard shortcuts (`Space/K`, `←/J`, `→/L`, `M`, `F`, `S`, `I`, `C`, `Esc`), and full Watch Together sync/lobby/invite flow.
