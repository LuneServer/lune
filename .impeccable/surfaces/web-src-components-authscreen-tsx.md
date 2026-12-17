---
version: 1
slug: "web-src-components-authscreen-tsx"
primary_target: "web/src/components/AuthScreen.tsx"
related_targets: ["web/src/components/TotpEnrollmentScreen.tsx","web/src/components/DevicePair.tsx","web/src/components/PreferencesModal.tsx","web/src/components/ProfileSwitcherModal.tsx","web/src/components/ThemeSwitcher.tsx","web/src/components/shell/AccountMenu.tsx","web/src/components/shell/NotificationsMenu.tsx","web/src/components/shell/CommandPalette.tsx","web/src/components/WatchTogetherInviteToasts.tsx"]
---

# Surface Brief: Sign-in, Settings, Device Pair & Shell Chrome

## 1. Purpose & Scope
Brings the remaining non-console viewer surfaces into Lune's "The Screen-Lit Room" design system:
- **Entry & Pairing:** `AuthScreen.tsx` (Sign-in, Initial Setup, Invite acceptance, 2FA login), `TotpEnrollmentScreen.tsx` (mandatory 2FA onboarding), `DevicePair.tsx` (RFC 8628 device code approval + Airlock self-service pairing).
- **Settings & Profiles:** `PreferencesModal.tsx` (Playback, Audio & Subtitles, Appearance, Account & Security, About), `ProfileSwitcherModal.tsx` (profile grid, PIN/owner unlock, create/edit/delete household profiles), `ThemeSwitcher.tsx`.
- **Shell Menus, Search & Toasts:** `shell/AccountMenu.tsx`, `shell/NotificationsMenu.tsx`, `shell/CommandPalette.tsx`, `WatchTogetherInviteToasts.tsx`.

## 2. Direction Contract (Direct Application of "The Screen-Lit Room")
- **Opaque Canvas Surfaces (`bg-surface`, `rounded-[24px]` / `rounded-[28px]`):** Sign-in card, TOTP enrollment card, Device Pair cards, Settings modal, Profile Switcher modal, and Command Palette dialog sit on canvas or dimmed backdrop and MUST be opaque `bg-surface` (`1px` subtle border, soft deep shadow) — never frosted glass (`The Glass Over Pictures Rule`).
- **Floating Glass Chrome (`lune-glass lune-rail`):** Reserved for popovers and toasts that float directly over artwork/ambient wash (`AccountMenu`, `NotificationsMenu`, `WatchTogetherInviteToasts`), matching `AppSidebar` and `GlassMenu`.
- **Buttons & Inputs:** Full-pill (`rounded-full h-11` / `h-12`) primary and secondary buttons following `The One White Pill Rule` (at most one primary `bg-accent text-on-accent` pill per view/dialog). Form fields use `rounded-xl h-11`, `text-base sm:text-sm` (preventing iOS Safari zoom), and `placeholder:text-ink-secondary` for WCAG AA contrast.
- **Strict Live Blue Rule:** Lunar Blue (`text-telemetry` / `bg-telemetry`) strictly marks live Watch Together invites and live unread notification badges — removed from static decorative icons (`Kids` badge, Airlock Shield icon, static Inbox/Bell icons). Fixed broken `text-success` class to `text-healthy` in `NotificationsMenu`.
- **Typography & No Telemetry on Viewer Entry:** Tight bold display tracking (`-0.03em`) on entry titles and modal/page headlines; `11px` uppercase `tracking-[0.06em]` reserved strictly for group headers inside settings/menus/palettes; remove `edge:` server telemetry from Sign-in card.
- **Accessibility & Still Room Floor:** `44px` (`w-11 h-11` / `min-h-11`) targets on close buttons, icon buttons, and menu actions; full WAI-ARIA `radiogroup` arrow-key support on `ThemeSwitcher`; `motion-safe:animate-spin` on all loading spinners; `focus-visible:ring-2` everywhere; safe-area bottom insets on mobile dialogs/toasts.
