# Sandbox variants

## Why

Every sandbox starts from the same machine: a Linux box with the runner, Claude Code and Chrome. An agent there cannot run an Android app or take a screenshot of one, and the device tools funny already has are refused in every sandbox. InstaBox offers an `android` machine (Android 14 in a container, controlled with `adb`), but funny always asks for InstaBox's default one.

## What Changes

- A sandbox has a **variant**: `base` (as today) or `android`. A provider declares the variants it can run and the memory each needs; only InstaBox declares `android`.
- Each user picks the variant per project, next to the connection and the size. `base` is the default and nothing changes for existing projects.
- Runner templates are kept per variant. Building one never deletes the other's template of the same build; the `android` template is built only once a project uses it.
- A thread's sandbox stores its variant, so a retry or a recovery provisions the same kind of machine.
- In an `android` sandbox the agent gets the `funny_device` tools, for the Android of its own machine. Desktop tools stay refused in every sandbox.
- Fix: choosing a connection without a size stores the provider's default size, as the `project-sandbox-settings` spec already says, instead of an empty one that a later save sent back and the server refused.

## Capabilities

### New Capabilities

- `sandbox-variants`: which kinds of sandbox a provider can run, how a project picks one, how its templates are kept, and which tools its agent gets.

### Modified Capabilities

## Impact

- `packages/sandbox` (contract, template manager, InstaBox / fake providers), `packages/shared` (variant ids, columns), `packages/server` (migration 199, project sandbox settings, launch, prewarm), `packages/runtime` (device tools gate), `packages/client` (project settings).
- Not in this change: a desktop variant, published Docker images, Android on Boat, and the Device panel for a sandbox's Android (it keeps showing the devices of the user's own runner).
