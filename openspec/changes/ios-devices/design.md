# Design

## Context

Devices are known by their adb serial in the reservations, the tools, the routes and the panel. `agent-device` 0.22.18 drives iOS through an XCTest runner that it builds with Xcode, and answers in points.

## Decisions

### D1. An iOS device is a device whose serial is its UDID

A UDID never looks like an adb serial, so `isIosSimulator` and `isIosPhone` tell from the string alone. Reservations, the line and the panel keep one kind of name. `withIosDevices` joins the lists; a Mac without the Android SDK still has its iOS devices.

`hasXcode()` looks for `simctl` in the developer folder. Running `xcrun` to find out would open Apple's install dialog on a Mac without the tools.

Alternative: a `platform` field everywhere. It touches every stored reservation and every route, for something the name already says.

### D2. Simulators through `simctl`

Listing, booting, shutting down and logs are plain `simctl` commands. They need no engine, so the panel lists and starts a simulator even where `agent-device` is missing.

A simulator is the user's own, and has no clean copy like `-read-only` on Android. It is never erased, and a thread that asks for one that is held joins the line. It counts in the emulator limit.

### D3. One kept session per device

On Android each call has its own session. On iOS that would close the app after each action, and the engine measures only the app its session opened. So each device has the session `funny-ios-<udid>`. The daemon leaves when idle and takes the sessions with it, so a session is opened by the first call that misses it; the daemon refuses such a call before it touches the device, which makes the second try safe.

A session without an app hides the app in front. On a simulator such a read closes the session and reads again, then the home screen. On an iPhone the agent is told to open the app.

The runner is built and started once per device (minutes the first time), ahead of the first touch.

### D4. The same tools, dispatched once

`device-tools.ts` decides which device a call may use, then sends an iOS one to `ios-tools.ts`. Answers have the same shape, refs included. `install_apk` takes an `.app` or an `.ipa`. Keys are a fixed list. The iOS part of the instructions is only given with Xcode.

### D5. An iPhone only when it is asked for

An iPhone is never the implicit device. `device_connect_phone` with `platform: "ios"` reserves one that is connected and free, or says how to connect one. It shows no card: pairing belongs to Xcode, and nothing funny could offer there would help. Signing is configured with environment variables of the runner, which are passed to the engine; a key goes by its path.

### D6. Touch is played as a whole gesture

XCTest has no finger that can be held from outside. The operations from `down` to `up` become one tap, long press, flick, drag or pinch, played when the finger is let go.

### D7. No video

The panel already falls back to JPEG captures. A simulator's stream would need a second encoder path that could not be tried here.

## Risks

- **Nothing here ran on a Mac.** The real daemon was driven by a fake `xcrun` on Linux. The XCTest runner, real accessibility trees, signing, landscape and speed are unknown. The first use may need fixes. Everything is behind `hasXcode()`, so no other runner is at risk.
- The first runner build takes minutes and may fail on an Xcode the engine does not know. The reason is shown.
- Another program that tests on the device makes the engine refuse; the agent is told so.
