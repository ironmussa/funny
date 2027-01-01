# Tasks

## 1. Runner: state and sign-out

- [x] 1.1 Capture real output of `grok login --device-auth`, `grok logout` and the signed-out handshake as test fixtures; verify the fixtures contain no live codes or tokens
- [x] 1.2 Account state for Claude (per profile), Codex and Grok, including environment keys; verify with tests using fake CLIs
- [x] 1.3 Sign-out routes on the owner's runner; verify tests for each provider, an unknown profile and a browser-supplied path

## 2. Runner: sign-in

- [x] 2.1 Attempt state machine and service (single attempt, cancel, expiry, process cleanup); verify transition and cleanup tests
- [x] 2.2 Codex adapter over the app server; verify against a fake app server
- [x] 2.3 Claude adapter (URL, pasted code, wrong code); verify with a fake CLI and that no log contains the code
- [x] 2.4 Grok adapter from the fixtures of 1.1; verify parser and failure tests

## 3. Client

- [x] 3.1 Accounts section with confirmation on sign-out and settings-index entries; verify component tests and `fitness:settings-index`
- [x] 3.2 Sign-in dialog for both flows, with copy and cancel; verify component tests
- [x] 3.3 Sign in / out per Claude profile, and "Connect" of the setup dialog using the new dialog; verify updated tests

## 4. Enable and disable

- [x] 4.1 Reproduce what a thread of a disabled ACP provider does today and add a regression test that it never runs on Claude
- [x] 4.2 Persist the choice for Claude and Codex and filter the pickers, including a disabled default model; verify tests and a runner restart
- [x] 4.3 Refuse to disable the last enabled provider; verify a test

## 5. Integration

- [x] 5.1 `bun run lint`, `bun run typecheck` and affected tests pass
- [ ] 5.2 In `dev:instance`, check the three sign-in dialogs; the user completes a real sign-in for each provider
- [x] 5.3 Document the section in openwiki
