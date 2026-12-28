# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- All adb calls go through `runAdb` in `device-adb.ts`, with argument arrays and no shell. `adb pair` reads the code from its standard input when it is not an argument (checked with adb 37.0.1).
- `DevicePane` polls `GET /api/device/status` and drops every device whose state is not `device`, so an `unauthorized` phone is invisible. `parseAdbDevicesOutput` splits on spaces and reads "no permissions (…)" as the state `no`.
- `device-leases.ts` owns which thread uses which device, keeps its book in `<data dir>/device-leases.json`, and can already wake a thread (`wake`). An unreadable book is replaced by an empty one.
- Android pairs by QR like this: the code holds a service name and a password made by the computer; the phone then announces `_adb-tls-pairing._tcp` under that name, and the computer pairs with that address and password. A paired phone announces `_adb-tls-connect._tcp`, which adb connects to by itself in most setups.
- `adb mdns services` lists both kinds of announcement.

## Goals / Non-Goals

**Goals:**

- One implementation of connecting, used by the panel and by the thread's card.
- The pairing secret stays between the runner and the owner's browser.

**Non-Goals:**

- A second discovery stack beside adb's, or any pairing protocol of our own.
- Detecting a USB phone that adb does not list. The dialog shows a checklist instead.
- Unpairing on the phone. Only the phone can revoke a computer.

## Decisions

### D1. Extend `funny_device`; no new MCP server

An agent needs one more verb, on the devices this server already owns. A second server would split the reservations and add tools to every start. The tool is under the same gates as the others (`canUseDevice`, the permission mode, the tool policy). It is left out in a sandbox, whose Android is fixed.

### D2. A pairing is a short-lived session on the runner

`phone-pairing.ts` holds at most one session per user, in memory, with its transitions in one table:

```
waiting ──found──▶ pairing ──paired──▶ connecting ──online──▶ connected
   │                  │                     │
   └── expired        └── failed            └── failed
(any state that has not ended ──cancel──▶ cancelled)
```

- `POST /api/device/pairing` starts one: `{ method: 'qr' }`, or `{ method: 'code', address, code }`. `GET` reads it, `DELETE /api/device/pairing/:id` cancels it (by id, so a dialog that closes late does not cancel the next pairing).
- A QR session lasts 2 minutes, then the dialog offers a new code. Starting another cancels the previous one.
- The loop is an Effect with a timeout and interruption, which ends the running `adb` child.
- After pairing it waits for adb to connect by itself, then runs `adb connect` on the announced address, or the one typed, if it has not. A session is `connected` only when `adb devices` lists the phone as `device`.

In memory, not in the book: a session outlives neither its secret nor the open dialog. After a runner restart the read answers "none" and the dialog offers to start again.

_Alternative:_ keep the loop in the browser. Rejected: a closed tab would leave the pairing half done.

### D3. Secrets

The QR password is made with `crypto.randomBytes`, for one session. The runner returns the QR payload only to the request that starts the session; `GET` never repeats it. The code and the password go to adb by standard input, so they are not in the process list, and are removed from adb's error text. Neither is logged, stored, sent in a realtime event or returned to an agent.

### D4. The address is validated

The manual address must be a literal IP and a port, in a private, link-local or shared (`100.64.0.0/10`, used by VPNs such as Tailscale) range. No host names. This keeps the route from being a way to make the runner dial arbitrary hosts, and an argument can never start with `-`. Loopback and the metadata address are refused too, and the same rule filters the addresses phones announce.

A phone pairs on one port and connects on another. Discovery finds the second; when the network hides the phone, the form takes it as an optional second address (`connectAddress`).

### D5. When discovery does not work

`adb mdns check` runs when the dialog opens. If discovery is not available, the QR tab says so and the code tab opens with the address field. With discovery, the code tab lists the phones that show a pairing code, and only the code is typed. After 20 seconds without finding the phone, the dialog shows the likely causes: another network, a guest network that isolates devices, a VPN, or a runner on another machine. It names the runner's host, so a user with a remote runner sees which computer the phone must reach.

### D6. Problems are data, words are the client's

The status gains `phoneProblems: { serial, transport, problem }[]` with `problem` one of `unauthorized`, `offline`, `no-permissions`, `other`. The client has the text of each. The parser is corrected to read "no permissions" whole. `devices` keeps its meaning.

### D7. Known phones

`<data dir>/device-phones.json` (mode `0600`) keeps the hardware serial (`ro.serialno`), model, and last connection. The hardware serial is the identity, because a phone's adb serial is different by USB and by Wi-Fi, and its Wi-Fi port changes.

- A phone connected both ways is listed once in the panel, by USB. For an agent it counts as one free device, so it no longer causes "several devices are free", and a reservation of it covers both of its adb serials.
- "Reconnect" looks for the phone's announcement and connects to it. If it is not announced, the dialog says to turn on Wireless debugging, which Android turns off after a restart or a change of network.
- "Forget" removes the phone from funny's list and disconnects it. The text says that access is revoked on the phone.

### D8. The agent's request

`device_connect_phone` takes an optional `reason`, shown on the card.

1. The thread already has a phone, or one is free: it is reserved and the serial returned at once.
2. Otherwise a request is recorded and the tool returns at once, telling the agent to end its turn.
3. When a phone nobody holds comes online, by whatever way, the oldest pending request gets it: it is reserved for the thread, which is woken with the serial.
4. If the owner declines, or 30 minutes pass, the thread is woken once with that outcome.

Requests live in the reservation book, since reserving a phone and settling a request must be one serialized step and both must survive a restart. States: `pending → connected | declined | expired | cancelled`, `cancelled` being a deleted or archived thread, which is not woken. The new list has an empty default: without it an existing file would fail to parse and every reservation would be lost. The last 50 settled ones are kept for their cards.

The scan runs while a request is pending, and a finished pairing triggers it at once. A thread has at most one pending request.

_Alternative:_ the server's `secret-requests` machinery. Rejected: it needs a table and data operations for something only this runner can settle.

### D9. The card

The card for the tool reads its request by id from the runner (`GET /api/device/phone-requests/:id`) and declines with `POST …/:id/decline`. It uses `requestForThread`, so it reaches the runner of that thread's project, and so does the dialog opened from it. Both routes check the request's user. Only the owner gets the button; anyone else sees the reason and that the owner has to connect a phone.

### D10. The dialog

`ConnectPhoneDialog`, built from the installed shadcn components, opened by the panel's toolbar, its empty state and the card. It polls the session while open and cancels it when closed. The QR is drawn as SVG by a small encoder with no dependencies, dark on a white plate in every theme, because phone cameras read an inverted code badly. The payload never leaves the page.

The status names the feature (`phoneConnect: true`); without it, from an older runner or in a sandbox, no button is shown.

The dialog says that agents in the user's threads can operate the phone while it is connected, as they already can with any free device.

### D11. Telemetry

`device.phone.pairing` counts sessions by method and result, and `device.phone.request` counts requests by outcome. No address, serial or model.

## Risks / Trade-offs

- [Networks block discovery] → Manual address, and USB.
- [`adb mdns services` text changes between versions] → One parser, tested with recorded output; an unknown line is skipped.
- [Manufacturers name the settings differently, and some need more, such as Xiaomi's "USB debugging (Security settings)" for touch] → The steps name the setting and carry a note for these brands.
- [An agent operates a personal phone] → The dialog says so. The permission mode still applies to each call.
- [A phone plugged in for another purpose is given to a waiting thread] → Only while a request is pending; the panel shows the reservation and can release it.

## Migration Plan

Deploy runner and client in any order. A rollback of the runner ignores the new list in the book and drops it on its next write; pending requests are then lost and their threads are not woken.
