# Tasks

## 1. Variants and installer (`desktop`)

- [x] 1.1 Archive `sandbox-variants`, so its capability exists; verified by `openspec validate sandbox-desktop-variants --strict`
- [x] 1.2 Add `desktop` and the table of what a variant has to `@funny/shared/sandbox-variant`, and move `isAndroidSandbox` onto it; verified by unit tests over every variant
- [x] 1.3 Install the display packages and the session script for `desktop`, started before the runner with systemd and without it; verified by script tests and by a run in a clean Ubuntu container where an Electron app is listed
- [x] 1.4 Declare `desktop` on InstaBox, Railway and the fake provider; verified by the provider contract suite and a template-name test

## 2. Desktop tools in a sandbox

- [x] 2.1 Extend `canUseDesktop` and `withDesktopMcpServer` for a sandbox with a desktop (no Preferences, headed on, read-only and tool policy still refused); verified by tests for owner, factory, automation, read-only and orchestrator threads
- [x] 2.2 Send desktop events with the thread id from a sandbox, and add the server rule by stored variant; verified by event handler tests: own thread, other thread, empty thread, `base` sandbox

## 3. Desktop panel

- [x] 3.1 Route the panel's stream calls through the thread context and skip the Preferences check in a sandbox; verified by route tests and a test that an offline sandbox never reaches the local runner
- [x] 3.2 Keep the panel's state per desktop and show the focused thread's, without the window choice in a sandbox; verified by store and component tests
- [x] 3.3 Show `desktop` in the variant picker, and update openwiki and CLAUDE.md; verified by component tests and `fitness:settings-index`

## 4. Real test of `desktop`

- [ ] 4.1 On Railway and on InstaBox: a thread opens an Electron app, types and clicks, and the panel shows live video; record start times on the fly and from the template, and the template's size (InstaBox done; on Railway only without a thread)
- [ ] 4.2 A factory run in a `desktop` sandbox uses the tools in its implement step, and its reviewer is not offered them

## 5. Windows trial (decides groups 6 and 7)

- [x] 5.1 Write a script for one InstaBox `windows` machine that runs the five checks of design D7 and deletes the machine; verified by its written results added to design.md
- [x] 5.2 Decide with the user from those results: go on, change the checkout path design, or close the change with `desktop` alone. Decided 2026-12-25: go on

## 6. Windows sandbox

- [ ] 6.1 Put the Linux commands behind one interface and add the Windows ones (install, start in the desktop session, stop, project directory); verified by tests that the Linux commands are unchanged and by a real install
- [ ] 6.2 Declare `windows` on InstaBox with its template id and minimum memory, and show a refused plan as the thread's error; verified by provider tests
- [ ] 6.3 Refuse read-only starts there, and the factory's sandbox with `windows`; verified by runtime and settings tests
- [ ] 6.4 Show captures and the "no live video" text in the panel, name the Windows version in the picker, and update the docs; verified by component tests

## 7. Real test of `windows`

- [ ] 7.1 A thread edits a file, runs git, opens a program, types in it and shows a capture; a second thread starts from the saved template; record times and cost
