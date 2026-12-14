# Proposal

## Why

funny offers three interface fonts and four monospace fonts, all bundled and all loaded at startup, and one monospace font serves code, diffs, editors and the terminal alike. Developers already have the font they want installed (a Nerd Font for their prompt, a paid font like Berkeley Mono), and funny cannot use it. The terminal and the agent's long markdown answers want a different font than the editor and the menus, and there is no way to say so.

## What Changes

- A font can be **any font installed on the user's computer**, not only a bundled one:
  - in Chromium browsers, picked from the list the browser gives (after the user grants the local-fonts permission);
  - in the desktop app, picked from the list of the system's fonts, with no permission prompt;
  - in a browser without a list (Firefox, Safari), typed by name.
- A **curated catalog** of about ten bundled fonts (sans, reading and monospace) replaces the three plus four of today. A bundled font is downloaded only when it is chosen, not at startup.
- Two **new font slots**: a **terminal font** (follows the code font until set) and a **reading font** for chat messages and rendered markdown (follows the interface font until set).
- A **code ligatures** switch for editors, diffs and code blocks (terminals stay one character per column).
- The font picker shows each font in its own typeface, says when a chosen font is missing on this computer, and refuses a proportional font for the code and terminal slots.
- Editors and terminals re-measure their characters once a chosen font has loaded, so the cursor and selection line up with the text.
- Saved choices from today (`theme`, `geist`, `jetbrains-mono`, …) keep working.

Out of scope: on-demand Google Fonts, uploading font files, a separate size per area, and syncing font choices to the server profile (they stay per device).

## Capabilities

### New Capabilities

- `appearance-fonts`: which fonts a user can choose for the interface, reading, code and terminal slots, where the choices come from (bundled catalog, installed fonts, a typed name), how a choice falls back when the font is missing, ligatures, and that rendered text lines up once a font loads.

### Modified Capabilities

(none)

## Impact

- `packages/client-core/src/stores/preferences.ts`: new preference keys and a font value that is either a catalog id or an installed family name; parsing of today's stored values.
- `packages/client/src/lib/font-families.ts`, `platform/web/font-family-effects.ts`, `stores/settings-store.ts`: catalog, stacks, new CSS variables (`--font-reading`, `--font-code-ligatures`), lazy loading.
- `packages/client/package.json` gains the catalog's `@fontsource(-variable)` packages; the five theme fonts stay imported in `main.tsx` (themes name them).
- Settings > Appearance (`AppearancePreferencesSection.tsx`), a new font picker built on shadcn `Command` + `Popover`, the settings index (Appearance entries moved to `settings-index-appearance.ts`, read by `fitness:settings-index`) and the three locales.
- Monaco users (`MonacoCodeView`, `ShellEditor`, `PlanReviewDialog`), xterm (`web-xterm-session.ts`, `WebTerminalTabContent`), the diff (`VirtualDiff`) and the prose styles in `globals.css`.
- `packages/desktop` (Electron): the main process grants the `local-fonts` permission to the client's origin, so the picker lists the system's fonts without a prompt. (The first version was a Tauri command; the desktop app has since moved to Electron.)
