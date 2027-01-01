# Design

## Context

`services/provider-setup.ts` (runner) already installs the CLIs, resolves their executables and checks `claude auth status` / `codex login status`. "Connect" opens a project terminal with the login command. Grok has no status check (`unknown`). Only ACP built-ins (Grok among them) can be toggled: disabling one unregisters it, and `defaultProcessFactory` refuses a start on it (`disabledProviderProblem`).

## Goals / Non-Goals

**Goals:** see proposal.md.

**Non-Goals:** sandbox credentials; API key management (stays in AI keys); sign-in for other providers; a runner picker in the Accounts section.

## Decisions

- **Sign-in adapters behind one interface** (`start`, `submitCode?`, `cancel`, `status`, `logout`), in the runner.
  - Codex: the app server's `account/login/start {type: "chatgptDeviceCode"}`, `account/login/cancel`, `account/logout`, `account/read` (Codex 0.180 schema). Typed data instead of parsed text.
  - Claude: spawn `claude auth login` with piped stdio, read the `https` URL, write the pasted code to stdin; `claude auth status` / `logout`. Alternative: the Agent SDK's `claudeAuthenticate` control requests, rejected because they are undocumented.
  - Grok: spawn `grok login --device-auth`, parse link and code; `grok logout`. Status from the ACP `initialize` + `authenticate` handshake (`acp-discover.ts`). The output format is not verified: capture it from a real CLI before writing the parser.
- **Attempt is a state machine** (`starting → awaiting_user → verifying → succeeded | failed | cancelled | expired`), one table and a pure transition, in memory on the runner, keyed by user, provider and profile. A runner restart drops it. Expiry 15 minutes.
- **Polling, not events**, as the setup dialog does today: the dialog is short-lived.
- **Routes** under `/api/system/providers/:provider/account`, owner's runner by the existing proxy rules.
- **Disabling hides, it does not unregister.** Claude and Codex are only filtered from the pickers, and the choice is stored with the ACP selection. For ACP providers a start on a disabled one is already refused with a reason (`disabledProviderProblem`). The last enabled provider cannot be disabled.

## Risks / Trade-offs

- [CLI output changes break the Claude or Grok parser] → fixtures from real output, a visible error, and the terminal sign-in stays as fallback.
- [Sign-out also affects the user's own terminal CLI] → confirmation text.
- [A Grok session takes precedence over `XAI_API_KEY`] → the row shows the session; after sign-out it shows the key.
- [OpenAI accounts may need device code login enabled] → show the CLI's error text without codes or tokens.
- [Several runners: the section shows the default one] → name it in the section header.
