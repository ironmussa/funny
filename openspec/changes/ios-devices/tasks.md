# Tasks

## 1. Devices

- [x] 1.1 Tell iOS serials apart (`@funny/shared/ios-device`) and find Xcode without running anything; verify with tests
- [x] 1.2 List, start, stop and log simulators with `simctl`; verify with tests over recorded output
- [x] 1.3 Join them to the Android devices, the reservations, the line and the limit; verify with tests

## 2. Engine and tools

- [x] 2.1 Drive a device over one kept session; verify with tests and with the real daemon over a fake `xcrun` (listing, sessions, screenshots in points, install, launch, stop, a lost session)
- [x] 2.2 Dispatch the tools and refuse what iOS lacks; verify with tests
- [x] 2.3 `device_connect_phone` with `platform: "ios"`; verify with tests

## 3. Device panel

- [x] 3.1 Status, start, stop, screen, touch and log routes; verify the parts behind them with tests
- [x] 3.2 The panel's list, buttons and texts; verify with component tests

## 4. On a Mac with Xcode (nobody had one)

- [ ] 4.1 Start a simulator from the panel and from an agent; check the boot, the window, and that the test runner builds
- [ ] 4.2 Snapshot, tap, type, keys, swipe and pinch in a real app; check that refs hit their elements, also in landscape and on an iPad
- [ ] 4.3 Snapshot of the home screen, after `home`, and of an app the agent did not open
- [ ] 4.4 Touch and typing from the panel; measure how long a gesture and a capture take
- [ ] 4.5 `device_logs` and `device_performance` of a real app
- [ ] 4.6 A physical iPhone: signing, Developer Mode, install of an `.ipa`, a locked phone, unplugging it
- [ ] 4.7 Two threads and one simulator: the second waits and is woken
