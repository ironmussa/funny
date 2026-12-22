# Design

## Context

A project's sandbox is a connection and a size (`project_sandbox_settings`). `thread-sandbox-service.ts` creates the machine from the build's runner template, or from the provider's base image while the template is built in the background. The template manager keeps one template per provider account and build, and deletes every other one after a build.

InstaBox (docs read 2026-12-22): `POST /v1/machines` takes `templateId`, at most one of `templateId` and `snapshotId`. `android` is Debian 13 amd64 with systemd, sudo, git, Bun and Docker; Android runs in the container `instabox-android`, boots about 20 s after the machine, and is listed by `adb` as `emulator-5554` or `127.0.0.1:5555`. It wants the default size (8 GB) or larger. x86_64 apps only, no Google Play services.

## Decisions

### D1. The variant is a closed list in `@funny/shared/sandbox-variant`

`base | android`, with the environment variable that tells a runner its variant. The provider declares support in its capabilities as `variants: [{ id, minMemoryGb? }]`, so no code outside `providers/` branches on a provider id, and `resolveSandboxSize` offers only the sizes that fit. A provider's own template id (`templateId: 'android'`) stays inside its adapter. Free-form template ids were rejected: each needs its own tools and checks.

### D2. Templates per variant; cleanup by build, not by reference

The name holds the variant (`funny-runner-android-<version>`); `base` keeps its name, so existing templates stay valid. The manager's cleanup asked for "every template but this one", which would delete the sibling variant. It now asks the provider for the templates of _other builds_ (`listStaleTemplates(version)`), whatever their variant: a template of an old build is never used again, so a project that stops using `android` leaves nothing behind after the next deploy.

### D3. The android template is built when a project uses it

The prewarmer works from the distinct (connection, variant) pairs in `project_sandbox_settings`. Builds of one connection run one after the other, since a small plan allows one machine at a time.

### D4. The variant is stored on the thread's sandbox

`thread_sandboxes.variant`, like `size_id`: changing the project's variant later never changes the machine a retry or recovery provisions.

### D5. A project's variant and size belong to its connection

Picking another connection starts at `base` and that provider's default size, since the stored ones may not exist there. Picking a connection or a variant is checked at once, also while threads run locally: the composer's sandbox toggle can use it.

### D6. Device tools in an android sandbox

The server writes `FUNNY_SANDBOX_VARIANT` in the sandbox runner's env file. `canUseDevice` (`thread-context.ts`) allows a sandbox thread only on a runner with `android`. The runner refuses to start a sandbox thread's agent on any other machine, so the devices are the thread's own. The reasons that keep devices from automation and factory threads (they are the user's own, unwatched) do not apply to a throwaway machine; read-only threads stay refused.

There the server lists no `device_start` / `device_stop`: the machine has one Android, always on, and stopping it would leave the agent without it. A tool call waits for that Android to boot (connecting `adb` to it when it is not listed).

## Risks

- InstaBox does not say that a snapshot of an `android` machine can start another with Android working. If saving fails, threads install the runner on the fly (minutes, not seconds). Checked on 2026-12-22: it works. A second thread started from the snapshot with Android up and installed an app; it took 95 s against 45 s for the first one, which installed the runner on the fly.
- The variant is chosen per project, not per thread: a project needing both must switch.
- An app with ARM-only native code does not run on x86_64 Android.
