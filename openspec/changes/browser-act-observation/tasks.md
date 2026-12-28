## 1. Engine

- [x] 1.1 Schemas of `snapshot --delta` and of `data.observation`
- [x] 1.2 Page driver: snapshot as the base of changes, actions run with `--observe`

## 2. Tools

- [x] 2.1 `RefGenerations.applyChange`: refs of a delta, a full answer, a change against another base
- [x] 2.2 `action-observation.ts`: what `browser_act` tells, control, dialogs, late navigation, size limit
- [x] 2.3 `observe` argument, tool descriptions and server instructions
- [x] 2.4 `openwiki/integrations/agent-browser.md`

## 3. Verification

- [x] 3.1 Unit tests, and integration tests against a real headless Chrome
- [ ] 3.2 Check it in the desktop app's embedded browser
