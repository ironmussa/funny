# Tasks

## 1. Read what adb says

- [x] 1.1 Fix `parseAdbDevicesOutput` for "no permissions" and add `phoneProblems` and `phoneConnect` to `GET /api/device/status`; verify with parser tests on recorded output (`unauthorized`, `offline`, "no permissions") that fail without the fix
- [x] 1.2 Add the parser of `adb mdns services` and the discovery check; verify with tests on recorded output, unknown lines included
- [x] 1.3 Show the phones with a problem in the Device panel with their text in en, es and pt; verify with component tests and a story per problem

## 2. Pairing on the runner

- [x] 2.1 Add the shared browser-safe types and schemas, with the private-address rule; verify with a table test of accepted and refused addresses (public, host name, leading `-`, IPv6)
- [x] 2.2 Let `runAdb` take standard input and `phone-pairing.ts` run a session on its transition table with Effect; verify with a fake adb: scan, code, wrong code, expiry, cancel ending the child, a second session replacing the first
- [x] 2.3 Add the pairing routes, per user and refused in a sandbox, with the `device.phone.pairing` metric; verify with route tests that another user gets "none", that `GET` never holds the payload, and that a failure's message and log hold no secret
- [x] 2.4 Document pairing in `openwiki/architecture/agent-execution.md` and `CLAUDE.md`; verify that the paths named exist

## 3. Connect phone dialog

- [x] 3.1 Add the QR encoder after checking its license, size and dependencies; verify by decoding a rendered code in a test and that the client builds
- [x] 3.2 Build `ConnectPhoneDialog` (QR, code, USB, causes after 20 s, runner's host, notice about agents) with `data-testid`s and translations; verify with component tests per state and stories in light and dark
- [x] 3.3 Open it from the panel's toolbar and empty state, hidden without `phoneConnect`; verify with `DevicePane` tests, an older runner's status included

## 4. Known phones

- [x] 4.1 Add the phone list file keyed by hardware serial, and reconnect and forget with their routes; verify with tests on a temporary data directory, file mode included
- [x] 4.2 Count a phone connected by USB and Wi-Fi as one, in the status, in `pickDevice` and in reservations; verify that an agent is not asked to choose and that another thread is refused by either serial
- [x] 4.3 List the phones that are away in the panel with Reconnect and Forget; verify with component tests

## 5. The agent's request

- [x] 5.1 Add phone requests to the reservation book with an empty default and their transition table; verify that a book written before this change keeps its reservations
- [x] 5.2 Settle requests in the serialized step and in the scan (oldest first, declined, expired, thread gone, restart), with the `device.phone.request` metric; verify with a fake clock that each outcome wakes at most once
- [x] 5.3 Add `device_connect_phone` to `funny_device` with its instructions, absent in a sandbox; verify with tool tests for a free phone, a pending request and a second call
- [x] 5.4 Add the request routes and the card with its owner-only actions; verify with route tests for another user, and card tests and stories per state
- [x] 5.5 Document the tool in `openwiki/architecture/agent-execution.md` and `CLAUDE.md`; verify that the text matches the tool's description

## 6. Integration

- [x] 6.0 Say in the USB tab why no phone shows up: likely causes after 15 s, and a device the kernel could not read (`usb-fault.ts`); verify with the recorded kernel log and dialog tests
- [x] 6.1 Run `bun run lint`, `bun run typecheck` and the affected suites; verify that all pass
- [ ] 6.2 With a real phone on an isolated instance (`bun run dev:instance`): QR, code, USB with the prompt not accepted and then accepted, reconnect after turning Wireless debugging off and on; verify each with a screenshot
- [ ] 6.3 With a real phone and a real thread: the agent asks for a phone, the user connects it from the card, the agent is woken, installs an APK and takes a screenshot; verify in the thread
