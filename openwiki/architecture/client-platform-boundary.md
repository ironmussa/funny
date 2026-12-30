# Client platform boundary

`@funny/client-core` contains renderer-independent client behavior. It compiles with only the
ES2023 library and must not import React renderers, browser/Electron/Vite packages, DOM types, or
browser globals. `@funny/client` remains the React DOM application (served in browsers and in the
Electron desktop shell) and owns the concrete platform adapter.

## Composition flow

```text
browser / Electron environment
        │
        ▼
createWebPlatform ── validates ── ClientPlatform
        │                              │
        │                              ├─ storage
        │                              ├─ navigation
        │                              ├─ transport
        │                              ├─ lifecycle
        │                              ├─ semantic effects
        │                              ├─ desktop (optional Electron preload capability)
        │                              └─ diagnostics
        ▼
compatibility hooks/stores, API clients, realtime controllers, then React
```

Factories receive only the capabilities they use. They do not import the application composition
singleton. Compatibility modules in `@funny/client` bind vanilla stores to React and retain legacy
exports while callers migrate incrementally.

## Server-backed entity state: the data layer

Server-backed entities no longer live in Zustand stores. They live in `packages/client/src/data/`
(openspec change `adopt-tanstack-db-client`), which is renderer-independent: only the `hooks.ts`
file of each entity folder imports React, and the folder never imports `@/stores`,
`@/components` or `sonner`.

- **One `DataLayer` per session** (`data/runtime.ts`, `data/data-layer.ts`). It owns every
  collection, a shared query-core `QueryClient` and an abort signal, and is replaced when the
  user or active organization changes. Entity modules attach their resources lazily.
- **Collections** (TanStack DB) for rows with per-row writes: threads, projects, agent
  templates, git status, automations and runs, comments, jobs, watchers,
  pipeline approvals.
- **Queries** for request-shaped data: runner providers, sandbox connections, ACP models,
  template usage stats, project branch listings (`data/projects/branches.ts`), PR detail and
  review threads (`data/pull-requests/`). `staleTime` and in-flight de-duplication replace the
  former per-store cooldown and `loading` maps.
- **Writes**: user actions are optimistic transactions in `data/*/actions.ts`
  (`data/optimistic-write.ts` rolls back with a toast). Server responses and realtime events
  are synced writes through loaders and `apply*Event` functions. Thread writes are fenced per
  field (`data/threads/merge.ts`) so a response that started before a confirmed write cannot
  revert it.
- **Reads**: components use `data/*/hooks.ts` live queries; non-React code uses `data/*/read.ts`.
- **Resync**: `data/resync.ts` invalidates every query on reconnect and refetches those with a
  mounted reader.
- **Guardrail**: `scripts/fitness/check-client-data-layer.ts` (in `bun run lint`) rejects
  collection writes outside `src/data/**` (except the `stores/thread-row-writes.ts` shim) and
  the removed Zustand thread index (`threadsById`, bucket arrays) or its helpers.

The remaining stores hold UI state and the loaded thread payload (`threadDataById`: messages,
tool calls, events), which `stores/thread-mutations.ts` patches together with its
`activeThread` mirror.

## Store inventory

Classification is behavioral. “Portable” means the file is renderer-neutral or is a thin binding
over a core factory. “Mixed” means useful state is coupled transitively to the web API, app effects,
or another renderer store. “Web” means the state exists specifically to drive the DOM renderer.

| Classification    | Production files                                                                                                                                                                                                                                                                                                                                                   | Ownership note                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portable          | `circuit-breaker-store.ts`, `thread-mutations.ts`, `thread-read-store.ts`, `thread-row-writes.ts`, `thread-select-helpers.ts`, `thread-selectors.ts`, `thread-state.ts`, `thread-store-internals.ts`, `thread-types.ts`, `thread-view.ts`                                                                                                                          | Core factories or pure state/types. The two compatibility stores are React bindings over `client-core`.                                                                                                                                                                                                                   |
| Mixed             | `app-store.ts`, `auth-store.ts`, `commit-progress-store.ts`, `native-git-store.ts`, `pipeline-store.ts`, `presence-store.ts`, `profile-store.ts`, `project-store.ts`, `runner-status-store.ts`, `settings-store.ts`, `store-bridge.ts`, `thread-history-store.ts`, `thread-machine-bridge.ts`, `thread-store.ts`, `thread-ws-handlers.ts`, `workflow-run-store.ts` | State or transformations may be reusable, but the module still imports web API singletons, browser persistence/effects, React transitions, or other mixed stores. `settings-store` delegates portable preferences to core and retains server/CSS concerns. `project-store` receives route snapshots through the platform. |
| Intentionally web | `branch-picker-store.ts`, `browser-panel-store.ts`, `draft-store.ts`, `internal-editor-store.ts`, `media-preview-store.ts`, `preview-store.ts`, `review-pane-store.ts`, `terminal-store.ts`, `test-store.ts`, `thread-context.tsx`, `ui-store.ts`                                                                                                                  | Renderer interaction, panels, DOM/editor/terminal state, React context, or browser-only local UI persistence.                                                                                                                                                                                                             |

When moving a mixed module, extract its stable state transitions or a narrow action port. Do not move
an entire Zustand store merely because some fields are reusable.

## Intentionally renderer-specific areas

These stay in `@funny/client` and a future renderer supplies native equivalents instead of DOM
shims:

- layout measurement and browser observers;
- selection, scroll, drag-and-drop, shortcuts, clipboard, and focus behavior;
- CSS variable/theme application (portable preference values live in core);
- Monaco and terminal rendering;
- browser panels, preview windows, and DOM custom-event delivery;
- React hooks, contexts, components, and router bindings.

### Fonts (openspec `font-choices`)

Settings > Appearance has four font slots: interface, reading (chat messages and markdown; follows
the interface font while `inherit`), code, and terminal (follows the code font while `inherit`),
plus a code ligatures switch. The split follows the boundary above:

- **Core (`client-core/src/stores/preferences.ts`):** a choice is a string, stored per device —
  `theme`, `system`, `inherit`, a catalog id, or `family:<name>` for a font installed on this
  computer. `parseFontChoice` / `sanitizeFontFamilyName` keep a stored or typed name from ending
  or extending the CSS value. It knows no catalog: an unknown id falls back in the renderer.
- **Catalog (`lib/font-catalog.ts`):** the bundled fonts. The theme fonts (Geist, Noto and
  their monospace pairs) are imported in `main.tsx` because themes name them in `globals.css`; every other entry has
  a `load()` that fetches its own chunk only when a slot uses it.
- **Resolution (`lib/font-families.ts`):** one place turns the four choices into the CSS variables
  (`--font-sans`, `--font-mono`, `--font-reading`). A named family is always followed
  by the theme's font, so a font missing on this computer falls back by itself.
- **Theme fonts (`globals.css`):** a theme names two, `--theme-font-sans` and `--theme-font-mono`;
  all code uses the second one, file names included. What cannot read CSS (Monaco, xterm, the text
  measurements) takes the font in use from the variables with `useActiveFont` / `activeFontStack`
  (`platform/web/active-fonts.ts`): do not name a font in code outside the catalog.
- **Web effects:** `settings-store` loads the fonts in use (`loadWebFonts`) before it writes the
  variables (`platform/web/font-family-effects.ts`), keeping only the latest change. Monaco calls
  `remeasureFonts()` on every `document.fonts` `loadingdone` (`lib/monaco-setup.ts`); terminals use
  `useTerminalFontFamily` (`components/terminal/xterm-utils.ts`), which measures the cell again when
  one of their families finishes loading. Terminals never use ligatures.
- **Installed fonts (`platform/web/installed-fonts.ts`):** Chromium and Electron use
  `queryLocalFonts()` (Electron's main process auto-approves the `local-fonts` permission for the
  funny UI origin; regular browsers prompt once or read silently if already granted); elsewhere the
  picker takes a typed name. `lib/font-detection.ts` measures on a canvas whether a family is
  installed and whether it is monospace (code and terminal refuse a proportional font).

## Adding portable behavior

Move logic to `client-core` only when it has a concrete non-renderer use and can be expressed through
an existing narrow capability or action port. Add a capability only when injection is necessary,
provide an in-memory implementation, add a no-DOM test, and retain web parity coverage. Run
`bun run fitness:layering:test` and `bun run fitness:layering` to verify the boundary.
