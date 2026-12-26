# Proposal

## Why

An agent in a sandbox cannot open a desktop program: the machine has no screen and funny refuses the desktop tools there. So a sandbox or factory thread cannot check an Electron app, and nothing can check a program on Windows. A test on 2026-12-25 showed that funny's own desktop tools and screen capture work on a virtual Linux display, and InstaBox documents Windows Server 2025 machines.

## What Changes

- Two new sandbox variants beside `base` and `android`:
  - `desktop`: Linux with a virtual display, a window manager and the accessibility service. It needs no special image from the provider.
  - `windows`: Windows Server 2025, on InstaBox only.
- In both, the agent gets the `funny_desktop` tools for the desktop of its own machine, headed actions included. The Preferences switches that protect the user's own desktop do not apply there. Factory and automation threads get the tools too; read-only threads do not.
- The Desktop panel of a thread in such a sandbox shows that sandbox's desktop, never the user's own: live video on `desktop`, captures after each action on `windows`.
- The server accepts desktop events from a sandbox only when it is a `desktop` or `windows` one, and only for its own thread.
- A thread whose agent must run read-only does not start in a `windows` sandbox, and the thread says why.
- The Windows part starts with a trial on a real machine. If it fails one of the listed checks, `desktop` ships alone.

## Capabilities

### New Capabilities

- `sandbox-desktop`: the desktop of a sandbox: which threads may use it, what the Desktop panel shows, and which events the server accepts.

### Modified Capabilities

- `sandbox-variants`: two more variants, what each needs, and the rule that no sandbox is offered the desktop tools goes away. This capability is still in the finished change `sandbox-variants`, which must be archived first.

## Impact

- `packages/shared` (variant list, desktop event types), `packages/sandbox` (installer, provider variants, commands per operating system), `packages/runtime` (desktop gate, availability, stream route), `packages/server` (sandbox event rule, launch commands), `packages/client` (Desktop panel, variant picker).
- No database migration: the variant is already stored as text.
- Cost: a Windows machine on InstaBox is listed at 0.194 USD per hour for 4 vCPU and 8 GB, and needs its Pro plan (docs read 2026-12-25).
- Not in this change: a screen per thread on the user's own computer, live video from Windows, macOS, Windows 11, Modal as a provider.
