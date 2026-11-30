# Design

## Context

Font choices today are two enums in `client-core/src/stores/preferences.ts` (`UiFontPreference`, `MonoFontPreference`), stored in `localStorage` (`funny_ui_font`, `funny_mono_font`). `lib/font-families.ts` maps each id to a CSS stack; `platform/web/font-family-effects.ts` writes `--font-sans` / `--font-mono` (and `--font-mono-explorer`) on `<html>`; `settings-store.ts` applies them on change. Canvas renderers (Monaco, xterm) take a family string from `editorFontFamily(monoFont)` / `codeFontFamily`. All five `@fontsource` packages are imported eagerly in `main.tsx`. The desktop app is Tauri 2 (`src-tauri/`, commands in `lib.rs`), detected in the client as `isTauri` (`__TAURI_INTERNALS__`). Nothing re-measures Monaco or xterm when a font finishes loading.

## Goals / Non-Goals

**Goals:**

- One font value type for all four slots, covering theme, system, catalog and installed families, and parsing today's stored ids unchanged.
- Installed-font listing behind one client function with a desktop and a browser implementation.
- Catalog fonts in their own lazy chunks.
- One place that resolves a slot to a CSS stack and to a canvas family string.

**Non-Goals:**

- Font sizes stay as they are (`fontSize` small/default/large and the `*_FONT_SIZE_PX` tables).
- No server storage, no font files outside the client bundle.
- The gpuix client (`packages/client-gpuix`) is not changed.

## Decisions

### 1. A font choice is a string: catalog id, `family:<name>`, `theme`, `system` or `inherit`

`FontChoice` stays a plain string so the existing keys and parsers keep working:

- a catalog id (`geist`, `noto`, `jetbrains-mono`, `geist-mono`, `noto-sans-mono` keep their current ids; new ones are added);
- `family:<name>` for an installed or typed family (name trimmed, max 100 characters, quotes and commas stripped so it cannot inject a second family or break the CSS value);
- `theme`, `system`;
- `inherit` for the reading and terminal slots only (default for both).

An unknown value parses to the slot's default, as `parseChoice` does today. New keys: `funny_reading_font`, `funny_terminal_font`, `funny_code_ligatures`.

_Alternative:_ a JSON object `{kind, id}`. Rejected: it breaks the stored values of every current user and the cross-tab `storage` sync, for no gain over a prefix.

### 2. The catalog is one table with a lazy loader per font

`lib/font-catalog.ts`: `id → { label, category: 'sans' | 'serif' | 'mono', family, fallback, load: () => import('@fontsource-variable/…') }`. Proposed set: Geist, Inter, IBM Plex Sans, Noto Sans (sans); Literata (serif, reading); JetBrains Mono, Geist Mono, Fira Code, Cascadia Code, Iosevka, Source Code Pro, Noto Sans Mono (mono). Variable packages where they exist, `latin` subset. Vite emits each `import()` as its own CSS chunk, served by the funny server like the rest of the bundle.

Applying a slot calls `load()` then `document.fonts.load('16px "<family>"')`, and only then writes the CSS variable, so the swap happens once. At startup the variables are also written at once, so the page does not first render in the theme's fonts.

The five theme fonts (Geist Sans, Geist Mono, Noto Sans, Noto Sans Mono, JetBrains Mono) keep their eager imports in `main.tsx`: themes name them directly in `globals.css` (`--font-sans`, `--font-mono-explorer`), so they must be present whatever the user picked. They have no `load()` in the catalog.

_Alternative:_ keep eager imports for all. Rejected: every new catalog font would add CSS to the startup bundle. (A `@font-face` alone does not download the file, but the CSS for ~12 families with variable axes is not free, and it grows with the catalog.)

### 3. Installed fonts come from one function with two implementations

`platform/web/installed-fonts.ts` exports `listInstalledFonts(): ResultAsync<string[], InstalledFontsError>` where the error is `unsupported | denied`:

- **Tauri:** `invoke<string[]>('list_font_families')` (our own command, typed `Vec<String>`). The Rust command uses `fontdb` (`Database::load_system_fonts()`, collect family names, dedupe, sort), run on a blocking thread. `fontdb` is pure Rust and covers Windows, macOS and Linux (fontconfig paths) without linking a system library. Results cached for the session.
- **Browser:** `window.queryLocalFonts()` if present, called from the click on "Show installed fonts" (the permission prompt needs a user gesture). On load, `navigator.permissions.query({ name: 'local-fonts' })` lists silently when already granted. Families starting with `.` (macOS UI faces) are dropped.
- **Neither:** `unsupported`; the picker offers the typed-name field.

_Alternative:_ `font-kit` for Tauri. Rejected: heavier, links CoreText/DirectWrite/fontconfig, and we only need names. _Alternative:_ use `queryLocalFonts` inside Tauri. Rejected: WebKitGTK and WKWebView do not have it, and WebView2 would prompt.

### 4. Availability and monospace are measured on a canvas

`lib/font-detection.ts` (pure, takes a `CanvasRenderingContext2D` so tests can fake it):

- `isFamilyAvailable(name)`: width of a probe string in `"<name>", <generic>` differs from `<generic>` for one of `monospace`, `serif`, `sans-serif`. `document.fonts.check()` is not used: it returns true for families that are not installed.
- `isMonospaceFamily(name)`: advances of `i M W 0 @ .` match within 0.01px.

Catalog fonts skip both checks (their category is known). An installed family is checked when picked (refuse a proportional one for code/terminal) and when Settings opens (show "not installed on this computer"). Rendering never waits on the check: the stack always ends with the slot's default, so a missing family falls back by itself.

### 5. Slots resolve in one module

`lib/font-families.ts` turns the four choices into CSS values (`fontCssValues`) and canvas family strings (`editorFontFamily`, `terminalFontFamily`): `inherit` follows the parent slot (reading → interface, terminal → code); `theme` gives `null` (remove the variable); a catalog font of a category the slot does not offer is ignored. `applyWebFontFamilies` writes `--font-sans`, `--font-mono` (+ `--font-mono-explorer`), `--font-reading` and `--font-code-ligatures`. There is no `--font-terminal` variable: only xterm, which takes a family string, draws terminals. `globals.css`: `.prose` uses `font-family: var(--font-reading, var(--font-sans))`, code inside `.prose` keeps `--font-mono`. Canvas users read `terminalFontFamily()` (xterm) and `editorFontFamily()` (Monaco), replacing the direct `monoFont` reads.

### 6. Ligatures: CSS and Monaco only

`codeLigatures` sets `--font-code-ligatures` to `normal` or `none`, used as `font-variant-ligatures` on diff rows, code blocks and the file explorer, and Monaco's `fontLigatures` option. Terminals keep `none`: `@xterm/addon-ligatures` parses the font file, which it cannot reach for a web font, and a ligature spanning cells confuses column-based tools.

### 7. Re-measure when a font loads

`lib/font-ready.ts` subscribes once to `document.fonts` `loadingdone` and to slot changes, and notifies listeners. Monaco: one global listener calls `monaco.editor.remeasureFonts()`. xterm: each session sets `terminal.options.fontFamily`, calls `clearTextureAtlas()` (WebGL renderer) and `fitAddon.fit()`, alongside the existing font-size effect.

### 8. Picker UI

A `FontPicker` (shadcn `Popover` + `Command` with its own filtering, keeping the existing `preferences-*-font-select` test ids) with groups: Default (Theme / System, or Same as interface|code), Included with funny, On this computer (the "Show installed fonts" button, the list, a refusal note, and "Use “<typed name>”"). Each item renders its label in its own family. Instead of a virtualized list, the installed group draws at most 150 matches and says how many more there are: typing narrows it, and a capped list keeps cmdk's keyboard navigation. Code and terminal pickers show a sample line `0O 1lI {}=> !=`. Refusals use the existing toast. Settings index entries for the two new slots and the ligatures switch, with i18n in en/es/pt.

## Risks / Trade-offs

- [Rendering thousands of installed fonts in their own typeface is slow] → at most 150 rows drawn; typing narrows the list.
- [Canvas checks misreport a font whose metrics equal a generic family] → only used for warnings and the monospace refusal; the user can still type the name, and the stack falls back safely.
- [`fontdb` scan takes 100+ ms on systems with many fonts] → blocking thread, cached for the session, called only when the picker opens.
- [A typed family name is user text inside a CSS value] → strip quotes, commas, `;`, `{`, `}`, backslashes and cap the length before quoting it.
- [Fonts chosen on one device are missing on another] → per-device storage (unchanged) plus the "not installed here" note; syncing is out of scope.

## Migration Plan

No data migration: stored ids are a subset of the new values. The two new slots default to `inherit`, ligatures to off, so a user who changes nothing sees the same fonts. Rollback: an older client parses `family:…` or new catalog ids as unknown and falls back to `theme`.
