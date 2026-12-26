# Design

## Context

Variants, their templates and their storage exist (`sandbox-variants`). What does not fit a desktop yet:

- `canUseDesktop` answers false for every sandbox, and `withDesktopMcpServer` also asks for the owner's `desktopToolsEnabled`.
- Desktop events carry `threadId: ''` and are addressed to a user. `events-handler.ts` drops them when a sandbox sends them (`mayComeFromSandbox`).
- The Desktop panel calls `/api/desktop/*` with no thread context, so it always reaches the user's own runner.
- The installer, the env file, the start and stop commands and the checkout's parent directory are Linux shell (`runner-install-script.ts`, `checkoutProject`).
- A sandbox checks the project out at the same path as on the owner's machine (`/home/…`).

Measured on 2026-12-25 in a local Ubuntu 24.04 container with Xvfb and openbox, using agent-desktop 1.4.0 and funny's capture helper unchanged:

- A GTK editor could be read and typed into. The capture helper produced H.264 at 1280x800.
- An Electron 45 app was missing from the accessibility tree, even with `--force-renderer-accessibility`. It was listed when it was started again after `IsEnabled` and `ScreenReaderEnabled` of `org.a11y.Status` were set on the session bus.
- A button in it could be pressed without focus. Its text field refused `set-value`; `type --headed` (synthetic keys) worked.
- About 400 MB of memory in use with the apps open.

Not tested: a real sandbox, the panel, and anything on Windows.

## Goals / Non-Goals

**Goals:** one rule for "the desktop of this thread" that serves both variants; `desktop` works on any provider whose machine is a Linux with apt; Windows adds an installer and commands, not a second desktop feature.

**Non-Goals:** isolating several threads on one machine. A sandbox already holds one thread.

## Decisions

### D1. Two variants, and predicates over what a variant has

`SANDBOX_VARIANTS` becomes `base | android | desktop | windows`. Next to it, one table says what each has (`sandboxVariantHas(variant, 'desktop' | 'android')`; the operating system joins it with `windows`, group 6). Code asks the table, never `variant === 'windows'`. A `desktop` flag combined with `base` was rejected: templates and sizes are per variant already.

### D2. `desktop` is built by our installer

With `FUNNY_SANDBOX_VARIANT=desktop` the install script adds the display packages (Xvfb, openbox, dbus-x11, at-spi2-core, GStreamer with its X11 and x264 plugins, python3-gi, GTK, fonts) and a session script. The script starts Xvfb and the session bus, switches the accessibility status on, starts openbox, and writes `DISPLAY` and `DBUS_SESSION_BUS_ADDRESS` where the runner reads them. It runs before the runner in both start paths (the systemd unit and the supervised loop), so every program the agent opens finds accessibility already on.

The display and the bus have fixed addresses (`:99` and a socket in the user's home), written once at install in `/opt/funny-desktop/env`, so nothing has to pass from one process to the other at each start. The runner's control script starts the display and waits for it; without it no runner starts, and the start command's error, which the thread shows, names the display. Verified on 2026-12-25 in clean Ubuntu 24.04 containers, as root without systemd and as a user with it: install in about 68 s, an Electron app listed with no flag but `--no-sandbox`, the display back after its server was killed.

Unlike the optional tools of `base`, a failure here fails the install: a `desktop` sandbox without a desktop is the wrong machine.

InstaBox's own desktop (Xfce over VNC, display `:1`) was rejected as the base: it would tie the variant to one provider. Xvnc instead of Xvfb was rejected because the panel already has its own video.

InstaBox, Railway and the fake provider declare `desktop`. Boat declares it only after a real run there.

### D3. The desktop belongs to the thread in a sandbox

- `canUseDesktop(thread)`: in a sandbox, true when the variant has a desktop and the thread is not read-only, whoever started it. This is the rule `canUseDevice` has for Android.
- `withDesktopMcpServer` skips the owner's Preferences there: `desktopToolsEnabled` and `desktopHeadedEnabled` protect the user's own computer. Headed is on. `offersDesktop` (the tool policy) still applies, so an orchestrator gets nothing.
- The per-user hold (`desktop-busy`) needs no change: there is one thread per machine.

### D4. The panel follows the thread

Desktop events carry the sandbox's thread id in `data.threadId` (a runner's user event has only a type and its data on the wire, and its envelope `threadId` is always `''`); the user's own desktop names none. The panel shows one desktop at a time: the store knows whose it is, drops the picture and notes when it changes, and ignores a late frame or state of another. `/api/desktop/*` calls of a sandbox thread name that thread in the thread context header, which already routes to its own runner and never falls back to the local one. They name it explicitly (`requestForThread`), because the stop that follows a change of thread is about the thread that was left.

These calls do not wake a stopped sandbox, unlike the other requests of a thread: the panel renews its stream every 15 seconds, so an open tab would turn a paid machine on again each time it went idle.

The stream route's Preferences check applies only outside a sandbox. Choosing a window through the desktop portal is not offered on X11 in a sandbox: the whole screen is shown.

### D5. The server decides which sandbox may send desktop events

The sandbox part of the event check becomes a rule over the sandbox's stored variant: `desktop-session:*` is accepted from a sandbox whose variant has a desktop, when the event names that sandbox's own thread. The variant comes from `thread_sandboxes`, never from the runner. All else stays refused, with an empty `threadId` too: accepting one would let a sandbox draw on the panel of the user's own desktop. Events go to the thread's owner only; sharees do not see the desktop in this change.

### D6. Commands per operating system

`runner-install-script.ts` keeps the Linux commands and a sibling module holds the Windows ones, behind one interface: install, start with an env file, prepare the project's parent directory (only Railway stops a runner by command, and it has no Windows). `runnerCommandsFor(variant)` picks it from D1's table. InstaBox runs `exec` on Windows in Git Bash as an administrator, so the commands stay strings and the provider contract does not change.

On Windows the runner starts as a scheduled task in the logged-on desktop session, not as a service: a Windows service runs in a session without a desktop, where UI Automation finds no windows. The env file is readable by administrators and the runner's user only.

### D7. Windows is behind a trial

The documentation does not answer these, and each can stop the variant. A trial on one machine answers them before any Windows code beyond a script:

1. The runner starts there with Bun, connects and keeps its connection.
2. A process started through `exec` or a scheduled task reaches the interactive desktop, and `agent-desktop` lists its windows.
3. The checkout path. The server stores one POSIX path per thread. Bun resolves `/home/x` on the current drive (`C:\home\x`) while Git Bash maps `/home` to its own folder. The runner, git and the agent's Bash must agree on one directory.
4. Claude Code runs there and its Bash tool works.
5. A snapshot starts a second machine with the runner and the desktop working, and the time it takes.

The script is `spikes/windows-sandbox/run.ts`; it creates and deletes its own machines, and takes the InstaBox key from the environment of whoever runs it. InstaBox's page on Windows (read on 2026-12-25) says that a program started over SSH runs in the background, without a desktop, so the trial starts its checks as scheduled tasks of the signed-in user (`dev`) and compares.

Points 1, 2 and 4 must pass. If 3 fails, the design needs a path per sandbox and comes back for a decision. If 5 fails, the variant installs on the fly and the settings say it starts slowly.

### D8. What Windows leaves out

- **Read-only threads** (the factory's triage, review and sentinel) rely on bubblewrap. The runner refuses the start with a reason the thread shows, and does not fall back to a weaker mode.
- **Because of that, the factory cannot use a `windows` project sandbox.** The settings refuse the pair, instead of letting every run fail at triage.
- **Live video:** `desktopStreamBackend` stays Linux only. The panel shows the capture that follows each action.
- **native-git:** a Windows build is not part of the template unless the trial shows it builds in time; without it the runner uses the git command line, as today when the build fails.

## Risks / Trade-offs

- [The packages make `desktop` templates larger and slower to build] → the variant's template is built only for a project that uses it; `base` does not change.
- [Installing on the fly may pass InstaBox's 10 minute limit for one command] → the display packages are a separate command from the runner install.
- [An agent with a screen and a browser can be led by what it reads there] → it is the machine that thread already controls. It holds no GitHub PAT and only the secrets allowed in sandboxes. The tool texts keep marking screen content as untrusted.
- [Chromium does not list its page for assistive tools unless told before it starts] → D2 sets it for the whole session; a test opens an Electron app.
- [Windows Server is not Windows 11: some apps and the Store are missing] → the picker names the version.
- [A Windows machine costs more and InstaBox pauses it when idle] → the existing idle stop applies; the trial records what a pause does to the runner's connection.

## Migration Plan

Archive `sandbox-variants`, then ship `desktop` (server first, then the runner), then the Windows trial. Rolling back needs no data change: `sandboxVariantOf` reads an unknown stored variant as `base`. A project set to a new variant then gets a `base` machine.

## Results on Railway (task 4.1, 2026-12-25)

Run against the provider directly, with no thread: Railway needs a server with a public URL.
One sample each unless noted.

| Step                                 | Time                              |
| ------------------------------------ | --------------------------------- |
| Machine running                      | 3 s                               |
| Install on the fly                   | 143 s (display 80 s, runner 60 s) |
| Build the template                   | 337 s and 355 s                   |
| From the template to a ready display | 6.4 to 7.3 s (three starts)       |

The disk holds 9.5 GB, Railway's base image included. About 1 GB of memory was in use with an
Electron app open. In a machine of each kind the agent's tool typed, clicked and captured that app.

The live video did not start at first: the image puts mise's Python before the system's, which is
the one with `python3-gi`. With the system's Python the stream was live and its 80 frames decoded.

## Results on InstaBox (task 4.1, 2026-12-25)

Two real threads on a local server (`dev:instance`), driven by Claude Opus 5.6.

- The agent installed Electron, typed, clicked and showed a capture with funny's desktop tools.
- The Desktop panel showed the sandbox's screen 0.8 s after Start, with the agent's cursor and the list of its actions.
- Ready to run: 69 s installed on the fly, 55 s from the template (one sample each). The template was saved 109 s after its build started.
- `desktop_list_windows` does not see a program without accessibility (`xmessage`); the capture does.

A thread on Railway is still open: it needs a server with a public URL.

## Results on Windows (task 5.1, 2026-12-25)

InstaBox `windows` (Server 2025, 4 vCPU / 8 GiB), one full run of `spikes/windows-sandbox/run.ts`.

| Question                   | Result                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| 1. Runner                  | Yes. Connected in 14 s and held for the 120 s of the check, through a local server                  |
| 2. Desktop                 | Yes from a scheduled task (session 1): windows, tree and capture. None from `exec` (session 0)      |
| 3. One checkout path       | Yes, once `C:/home` is mounted on `/home` in Git Bash's `/etc/fstab`                                |
| 4. Claude Code             | Yes. A turn of 2.1.354 on a second machine ran its Bash tool in Git Bash and its Write tool, in 5 s |
| 5. Machine from a snapshot | Yes: stop 16 s, save 4 s, start 28 s; the desktop works and the runner connected in 34 s            |

The machine starts in 26 s. Bun and funny take 255 s, so the template matters here.

What the variant has to handle:

- `agent-desktop` needs the Visual C++ runtime, which Windows Server does not bring. Without it the program exits with 127 and no message. It installs in 3 s.
- InstaBox sets `MSYS2_ARG_CONV_EXCL=*` for the commands it runs. Git Bash then passes `/c/…` to git untranslated, and git clones into `C:\c\…`.
- A machine name is unique in the account.

In Notepad `agent-desktop` opened a menu with a plain click; typing needs `--headed`, as in Electron on Linux.

Not checked: the thread's own connection to a remote server.

## Results of the `windows` variant (task 7.1, 2026-12-25)

Three real threads on a local server (`dev:instance`), driven by Claude Opus 5.6.

- The agent wrote a file with its Write tool, saw it from Git Bash, committed it, opened Notepad, typed in it and showed a capture. The Desktop panel listed each action with the capture after it, and said that live video is not available.
- Ready to run: 122 s installed on the fly, 46 s from the template (one sample each).
- After a full stop of the machine, its start took 18 s and the runner was back 14 s later, with the file and the commit in place.
- funny stopped the idle machine after its 10 minutes, and the next message woke it and was accepted in 23 s, with the work in place.
- Turning on the factory's sandbox with `windows` is refused.

Found and fixed on the way:

- Bun does not run Claude Code's install script on Windows, so the main package's `bin/claude.exe` is a text notice. The runner uses the platform package's executable, and the installer runs it once.
- Defender makes `bun install` take 280 s instead of 33 s. The installer excludes funny's folder and Bun while it runs and removes the exclusion at the end.
- Bun's `fetch` ends a request after 5 minutes, less than an install may take.
