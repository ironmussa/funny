# packages/sandbox — CLAUDE.md

`@funny/sandbox` is the sandbox provider layer shared by the server and the issue factory: the provider contract, the registry and production catalog, the Boat / Instabox / Railway / fake providers, the runner install scripts, the runner build resolver and the template manager. Details of each variant and provider: [openwiki/operations/deployment-and-auth.md](../../openwiki/operations/deployment-and-auth.md), "Sandbox variants".

## Boundaries of the package

- **No server dependency.** Logging and metrics are injected (`SandboxObservability`, `src/observability.ts`).
- **A create request names its sandbox by an `ownerKey`**; the server passes the thread id. The package knows no thread.
- **Hosts reach providers only through the catalog** (`productionSandboxProviders`, `src/provider-catalog.ts`).
- **Test entries:** `@funny/sandbox/providers/fake` and `@funny/sandbox/testing` (the provider contract suite) are for tests.
- **What stays in the server:** the thread sandbox lifecycle, store, reverse link and routes are in `packages/server/src/services/thread-sandboxes/`.

## Sandbox variants

A sandbox is `base`, `android`, `desktop` or `windows` (`@funny/shared/sandbox-variant`; openspec `sandbox-variants`, `sandbox-desktop-variants`).

- **Chosen per project, stored on the thread's sandbox**, so a retry makes the same machine.
- **A provider declares its variants in its capabilities.** Never branch on a provider id.
- **Ask what a variant has** with `sandboxVariantHas(variant, 'desktop' | 'android')`, never by comparing ids.
- **Runner templates are kept per variant.** A server deletes only the ones in its own `TemplateLedger`, never from a listing of the provider account, which other funny servers may use. What they hold, where they are stored, and the separate image of `scripts/remote-test.ts`: [docs/guides/sandbox-images.md](../../docs/guides/sandbox-images.md).
- **`windows`** (InstaBox, Windows Server 2025) has a desktop too, but no live video and no read-only thread (`sandboxVariantRunsReadOnly`), so the factory's sandbox refuses it.
- **`desktop`** is a plain Linux box with a virtual display (Xvfb, `src/desktop-install-script.ts`).

## Runner commands

- **One source:** what a machine runs to install and start the runner comes from `runnerCommandsFor(variant)` (`src/runner-commands.ts`), one set per operating system. Do not write a shell command for a sandbox anywhere else.

## What a variant allows on the runner and the server

These rules are enforced outside this package; they are listed here because a new variant or capability must keep them.

- **Device tools** are gated by `canUseDevice` (`packages/runtime/src/services/thread-context.ts`): in a sandbox only on an `android` one, for its own Android.
- **Desktop tools:** in a `desktop` sandbox `canUseDesktop` (same file) allows every thread but a read-only one, factory runs included. The owner's desktop Preferences, which protect their own computer, do not apply there.
- **Desktop events name their thread** in `data.threadId`. The server takes them only from a sandbox whose stored variant has a desktop, and refuses one that names no thread, which is how the user's own desktop is sent.
- **The Desktop panel shows one desktop at a time** (`shownDesktop`, `desktop-panel-store.ts` in the client).
- **No `/api/desktop/*` request wakes a stopped sandbox** (`packages/server/src/middleware/proxy.ts`).
