# Proposal

## Why

funny already shows and operates a physical Android phone, but it does not help to connect one. The Device panel only says "connect a phone with USB Debugging". Pairing over Wi-Fi needs a terminal. A phone that adb sees but cannot use (`unauthorized`, `offline`, no USB permissions) is left out of the panel with no explanation. This hurts most when debugging a game, where an emulator does not stand in for the real GPU, touch and performance.

## What Changes

- The Device panel gets a **Connect phone** button, also while another device is shown. It opens a dialog with two ways:
  - **Wi-Fi**: a QR code the user scans from the phone's Wireless debugging screen. The six-digit code is the alternative, with the address typed by hand when the network hides the phone.
  - **USB**: short steps, and the phone appears by itself when it is plugged in.
- The panel lists phones adb sees but cannot use, each with what to do about it.
- funny remembers the phones that were connected, shows the ones that are away, and reconnects a paired one that is reachable without pairing again.
- The existing `funny_device` MCP server gets one tool, `device_connect_phone`. It shows a card in the thread with the same dialog, and wakes the thread when a phone is connected and reserved for it. The agent never sees the pairing code. No new MCP server is added.

Out of scope: iPhone, installing adb, game profiling (FPS, memory, temperature), filtered crash logs and `adb reverse`. A runner in the cloud cannot reach a phone at the user's home; this change says so and does not tunnel.

## Capabilities

### New Capabilities

- `device-connect-phone`: how a user connects a physical Android phone to their runner, what they are told when it does not work, how known phones come back, and how an agent asks for a phone.

### Modified Capabilities

None. Reservations are described by `device-emulator-queue`, a change that is not archived yet; its rules stay as they are and a phone connected here follows them.

## Impact

- **Runtime:** new modules in `services/device-automation/`, new routes under `/api/device`, the reservation file gains a list of phone requests, `adb devices` parsing is corrected for "no permissions".
- **Client:** `DevicePane`, a connect dialog, a tool card, `lib/api/device.ts`, translations (en, es, pt).
- **Shared:** browser-safe types for the pairing and the request.
- **Server:** no database change and no new route; `/api/device/*` is already proxied to the user's runner.
- **Dependencies:** one small QR encoder in the client.
- **Deploy:** runner and client. With an older runner the client does not offer the button.
