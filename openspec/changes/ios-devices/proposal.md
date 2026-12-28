# Proposal

## Why

The device tools and the Device panel only know Android. A user whose runner is a Mac cannot let an agent run an app on an iOS simulator or an iPhone, although `agent-device`, already an optional dependency of the runner, drives both.

## What Changes

- On a runner that is a Mac with Xcode, iOS simulators and connected iPhones appear beside the Android devices, in the agent's tools and in the Device panel.
- The same tools work on them (`device_start`, `device_snapshot`, `device_act`, `device_screenshot`, `device_logs`, `device_performance`, `device_stop`). What has no equal on iOS is refused with a reason.
- Simulators use the reservations, the line and the emulator limit that exist.
- `device_connect_phone` takes `platform: "ios"` to reserve a connected iPhone.
- On any other runner nothing changes.

Out of scope: video of an iOS screen, pairing an iPhone from funny, the log of an iPhone, rotating a simulator, Apple TV and Watch, and a cloud Mac sandbox.

**Built without a Mac.** Nobody could run Xcode while this was written. `tasks.md` separates what was checked from what still needs a Mac.

## Capabilities

### New Capabilities

- `ios-devices`: iOS simulators and iPhones of a Mac runner in the device tools and the Device panel.

### Modified Capabilities

None. The rules of `device-emulator-queue`, `device-connect-phone` and `agent-device-engine` (not archived yet) stay as they are.

## Impact

- **Shared:** `ios-device.ts` (which kind of device a serial names).
- **Runtime:** new `ios-*.ts` modules in `services/device-automation/`; the reservations, the tools, the engine and `routes/device.ts` change.
- **Client:** the Device panel's list, buttons and texts.
- **Server and database:** no change. No new dependency.
- **Deploy:** runner and client. Only a Mac runner sees a difference.
