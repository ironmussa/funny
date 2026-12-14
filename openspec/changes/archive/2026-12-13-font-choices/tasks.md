# Tasks

## 1. Font values and preferences

- [x] 1.1 Add `FontChoice` parsing to `client-core/src/stores/preferences.ts`: catalog ids, `family:<name>` (sanitized: quotes, commas, `;{}\`, max 100 chars), `theme`, `system`, `inherit` for reading/terminal; keys `funny_reading_font`, `funny_terminal_font`, `funny_code_ligatures`; setters and cross-tab sync. Verify with unit tests covering today's stored ids, unknown values, a hostile family name and the `storage` event path.
- [x] 1.2 Create `lib/font-catalog.ts` with the catalog (id, label, category, family, fallback, lazy `load`) and add the `@fontsource(-variable)` packages to `packages/client/package.json`. Verify `bun install` succeeds and a test asserts every catalog id resolves and the old ids still exist.

## 2. Resolving and applying slots

- [x] 2.1 Add `resolveSlot` to `lib/font-families.ts` (inherit → parent slot, theme → null, system, catalog, family), plus `editorFontFamily` / `terminalFontFamily`. Verify with unit tests for each kind and for inheritance after the parent changes.
- [x] 2.2 Extend `applyWebFontFamilies` and `settings-store.ts` to load the catalog font (`load()` + `document.fonts.load`) before writing `--font-sans`, `--font-mono`, `--font-mono-explorer`, `--font-reading`, `--font-terminal`; remove the eager `@fontsource` imports from `main.tsx`. Verify with a test that a slot change loads only that font, and with `bun run build` that each catalog font is its own chunk.
- [x] 2.3 Use `--font-reading` in `.prose` (code inside keeps `--font-mono`) and `--font-code-ligatures` on diff rows, code blocks and the explorer in `globals.css`. Verify in Storybook or the running app that agent messages follow the reading font and inline code does not.

## 3. Detection and installed fonts

- [x] 3.1 Create `lib/font-detection.ts` (`isFamilyAvailable`, `isMonospaceFamily`) taking a canvas context. Verify with unit tests using a fake context (installed vs missing, mono vs proportional).
- [x] 3.2 In the Electron desktop app, grant the `local-fonts` permission to the client's origin only (`packages/desktop/src/security.ts`, `isPermissionAllowed`), so `queryLocalFonts()` lists the system's fonts without a prompt; the client detects it with `window.funnyDesktop` (`autoGrantsLocalFonts`). Verify with `packages/desktop/src/__tests__/security.test.ts` (granted for the client origin, refused for any other). (First done as a Tauri command, `list_font_families` with `fontdb`; replaced when the desktop app moved to Electron.)
- [x] 3.3 Create `platform/web/installed-fonts.ts` (`listInstalledFonts(): ResultAsync<string[], 'unsupported' | 'denied'>`): `queryLocalFonts` with the silent path (the Electron auto-grant, or a browser's `permissions.query` already granted), `.`-prefixed families dropped, session cache. Verify with unit tests for Electron, granted, denied, empty list and unsupported.

## 4. Re-measuring editors and terminals

- [x] 4.1 Create `lib/font-ready.ts` (one `document.fonts` `loadingdone` subscription plus slot changes) and call `monaco.editor.remeasureFonts()` from it; switch Monaco users (`MonacoCodeView`, `ShellEditor`, `PlanReviewDialog`) to `editorFontFamily` and pass `fontLigatures`. Verify with a test that a font load event triggers one remeasure, and manually that the cursor lines up after switching the code font.
- [x] 4.2 Switch xterm (`web-xterm-session.ts`, `WebTerminalTabContent`) to `terminalFontFamily`, and on change or load set `options.fontFamily`, `clearTextureAtlas()` and `fit()`. Verify with a test on the session update path, and manually that a terminal opened before its font loaded realigns.

## 5. Settings UI

- [x] 5.1 Build `components/settings/FontPicker.tsx` (Popover + Command; Default / Catalog / Installed groups; label in its own font; virtualized installed list; typed-name input; "Show installed fonts" button; mono sample; monospace refusal toast; "not installed on this computer" note; `data-testid` on every control). Verify with component tests for each group state (granted, denied, unsupported, desktop) and the refusal.
- [x] 5.2 Replace the two selects in `AppearancePreferencesSection.tsx` with four `FontPicker`s and add the ligatures switch; add the settings-index entries and the en/es/pt strings. Verify `bun run lint` (including `fitness:settings-index` and `fitness:client-styling`) passes and the settings filter finds "terminal font" and "ligatures".

## 6. Integration

- [x] 6.1 Run `bun run lint`, `bun run typecheck` and the client tests (done: green except `shortcut-target-preloads`, which fails on master too), then check in the app: a fresh profile looks unchanged, a catalog font downloads only when picked, an installed font works in Chromium and in the desktop app, a typed name works in Firefox.
  - Partial, 2026-12-13 with Playwright's Chromium against an isolated instance: a fresh profile renders in Geist Sans and requests only the Geist Sans and JetBrains Mono files; opening the interface picker fetches the catalog fonts it previews (the preview requirement), and picking Inter renders the interface in it without a reload; with the local-fonts permission the picker lists 150 installed fonts, and picking DejaVu Sans renders the interface in it (`document.fonts.check` true). In Playwright's Firefox 151 the picker offers no installed list (it says the list is unavailable) and a typed name instead: typing DejaVu Sans renders the interface in it, and a name that is not installed shows "… is not installed on this computer". Desktop app: the Tauri check (`cargo test --lib fonts`) no longer applies: the desktop app is now Electron, which lists fonts through `queryLocalFonts` with `local-fonts` granted by the main process (`security.test.ts`, and the Electron case in `installed-fonts.test.ts`). Desktop app, 2026-12-14: in a running Electron window (the desktop app loaded from an isolated instance with `FUNNY_DESKTOP_DEV_URL`), `window.funnyDesktop` is present, the `local-fonts` permission reads `granted` with no prompt, and `queryLocalFonts()` returns 2849 faces. Opening the interface font picker lists them at once under "On this computer" (156 rows, no "Show installed fonts" button), and picking Arimo sets `--font-sans` to `"Arimo", 'Geist Sans', …` with `document.fonts.check` true.
- [x] 6.2 Document the font slots and sources in `openwiki` (client architecture page) and verify the links resolve.
