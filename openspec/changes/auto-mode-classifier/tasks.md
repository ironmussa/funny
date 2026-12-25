# Tasks

## 1. The gate

- [x] 1.1 `ClaudeToolGate` gives no decision in auto mode unless a rule, an approval or a denial answers; verified by `auto-mode-classifier.test.ts`.
- [x] 1.2 `preapprovedTools`: nothing in auto mode, as before in the others; verified by the options passed to `query()`.
- [x] 1.3 `answerPrompt`: `canUseTool` waits on the live card in auto mode; verified for allow, deny and a stopped turn.

## 2. Factory

- [x] 2.1 The refusal of `auto` gives its real reason; verified by `factory-flow-validation.test.ts`.

## 3. Integration

- [x] 3.1 The experiment repeated through `SDKClaudeProcess` with the real CLI: Bash, MCP, `funny_run_command`, repeated blocks with an approval, ordinary work.
- [x] 3.2 Docs: `CLAUDE.md`, openwiki agent-execution.
- [x] 3.3 `bun run lint` and `bun run typecheck` pass.
- [ ] 3.4 Checked in an isolated instance: the card shows after several blocks and approving it goes on.
