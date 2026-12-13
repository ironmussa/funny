# Tasks: Browser Credentials Vault and Named Browser Profiles

## 1. Shared Domain, Crypto, and Protocol

- [ ] 1.1 Add `packages/shared/src/browser-credentials.ts` with origin pattern validation, `matchesAllowedOrigin` (exact HTTPS/loopback + single-label HTTPS subdomain wildcard), sanitized profile ID validation, and RFC 6238 `generateTotpCode`; verify with unit tests covering wildcard edge cases, scheme enforcement, and RFC 6238 test vectors
- [ ] 1.2 Add `browser_profiles`, `browser_credentials`, and nullable `projects.browser_profile_id` to SQLite & Postgres Drizzle schemas (`packages/shared/src/db/`) plus migrations and repositories
- [ ] 1.3 Declare `data:list_browser_credentials` and `data:resolve_browser_credential` in `@funny/shared/runner-data-operations` with strict scope/sandbox rules, and add `BrowserSessionCredentialPrompt` / `BrowserSessionCredentialDecision` to `protocol/browser/v1/interactive.proto` (regenerate bindings, descriptor, and golden tests)

## 2. Server Vault, tRPC API, and Approval Tokens

- [ ] 2.1 Implement server vault service (`packages/server/src/services/browser-credentials.ts`) encrypting `password` and `totpSecret` with `server-secrets.ts` AES-256-GCM keyring, write-only read projections, single-use `approvalToken` minting/verification, and audit logging
- [ ] 2.2 Add `@funny/api` tRPC procedures and server ports for `browserCredentials` (list, create, update, delete) and `browserProfiles` (list, create, rename, delete, assign to project)
- [ ] 2.3 Wire `data:list_browser_credentials` and `data:resolve_browser_credential` in `packages/server/src/services/data-scope.ts` and `grpc/data-handler.ts`, enforcing sandbox refusal for personal/non-opted-in credentials and server-side origin verification; verify with server unit tests

## 3. Runner Blind Fill, Redaction, and Named Profiles

- [ ] 3.1 Extend `EmbeddedTabManager` / `tab-policy.ts` (`packages/desktop`) and `BrowserHost` (`packages/runtime`) to resolve named persistent profiles (`persist:funny-browser-profile:<id>` and `<dataDir>/browser-profiles/<userId>/<profileId>/`) and support profile storage cleanup on deletion
- [ ] 3.2 Add `browser_fill_credential` to `funny_browser` MCP tools and `browser-session-manager.ts`: verify live `page.url()` origin before prompting, support `ask` approval round-trip and `auto` policy, compute TOTP on demand, fill targeted inputs via Playwright, and return `{ ok: true, filled }` without secret values
- [ ] 3.3 Register filled credential values in the session's `SecretRedactor` and redact `browser_snapshot` and `browser_evaluate` outputs (plus `<input type="password">` suppression); verify with runtime unit and integration tests

## 4. Client Settings, Browser Panel Key Menu, and Approval Banner

- [ ] 4.1 Add Settings UI for managing Browser Credentials (name, origins, username, write-only password, optional TOTP seed, `ask`/`auto` policy, sandbox opt-in for project credentials) and Browser Profiles, plus per-project profile selector in Project Settings
- [ ] 4.2 Add the `🔑` origin-filtered credential menu in `BrowserUrlBar.tsx` for 1-click user autofill (no clipboard) and "+ Save credential for this site" shortcut pre-filled with the active origin
- [ ] 4.3 Add the in-panel credential approval banner in `BrowserPanel.tsx` (rendered inside funny's UI outside `WebContentsView`) displaying credential name and runner-verified origin with **Fill** and **Deny** actions; verify with component tests and full `bun run lint` + `bun run typecheck`
