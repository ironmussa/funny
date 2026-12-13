# Proposal: Browser Credentials Vault and Named Browser Profiles

## Why

Users interact with authenticated web consoles (GitHub, AWS, cloud providers, staging apps) inside funny's browser panel so agents can configure APIs, permissions, and deployments. While the persistent default profile already preserves cookies across threads, sessions expire or trigger re-authentication (e.g., AWS SSO, GitHub sudo mode, 2FA/TOTP), and sharing one global cookie jar across every project expands blast radius when working on untrusted repositories. Users need a way to store domain-bound web credentials in funny's encrypted vault and isolate browser cookie profiles by project—without ever exposing plaintext passwords or TOTP seeds to the LLM or to webpages.

## What Changes

- **Encrypted Browser Credential Vault (`browser-credentials`):**
  - Store web credentials in funny's server database encrypted with the existing AES-256-GCM keyring (write-only after creation; never stored in Chromium's profile, cookies, or localStorage).
  - Support personal (user-scoped) and optional project-scoped credentials with `name`, allowed `origins` (exact hosts or single-label wildcard subdomains like `*.aws.amazon.com`), `username`, encrypted `password`, optional encrypted `totpSecret` (RFC 6238 6-digit code), and fill policy (`ask` by default, or `auto` for trusted dev/staging origins).
  - Manage credentials in Settings and from a quick key button (`🔑`) in the Browser Panel URL bar that shows only credentials matching the active tab's current origin for 1-click user autofill (plus "+ Save credential for this site").
  - Add blind agent credential filling (`browser_fill_credential` in `funny_browser` MCP): the agent sees only metadata (`name`, `origins`, `hasTotp`, `policy`), never values. The runner verifies the live tab's origin against the credential's allowlist, requests 1-click user approval in funny's UI (outside the webpage) when policy is `ask`, fetches the secret on demand for that single fill, types username/password/TOTP via Playwright, and returns only `{ ok: true }`.
  - Redact known credential values and `<input type="password">` contents from `browser_snapshot` and `browser_evaluate` outputs, and audit every create/update/delete/fill/refusal event.
- **Named Browser Profiles (`browser-profiles`):**
  - Keep a shared `default` persistent profile so logging in once persists across threads.
  - Allow users to create named persistent profiles (e.g. `Personal Cloud`, `Client X`, `Isolated`) and assign a default profile per project so cookies and storage stay isolated between trust tiers (mapped to `persist:funny-browser-profile:<id>` in Electron and per-profile user-data directories in headless Chromium).
- **Non-goals for v1:**
  - Automatic form-submit password capture (users add credentials explicitly in Settings or via the Browser Panel key menu).
  - Passkeys / WebAuthn emulation (handled manually via `Take over`).

## Capabilities

### New Capabilities

- `browser-credentials`: Encrypted, domain-bound web credentials stored in funny's server vault, 1-click user autofill, blind origin-verified agent filling with in-funny approval UI, TOTP generation, redaction, and auditing.
- `browser-profiles`: Named persistent browser cookie/storage profiles assignable per project across both the Electron embedded browser and headless Chromium hosts.

### Modified Capabilities

- None (existing `project-secrets` and `agent-browser-automation` contracts remain intact; browser credentials reuse the same keyring, redactor, and runner data-channel isolation architecture).

## Impact

- **Database & Shared (`packages/shared`, `packages/api`):** new `browser_credentials` and `browser_profiles` tables (SQLite + Postgres migrations), `project.browserProfileId` column, tRPC procedures, and `runner-data-operations` entries for on-demand credential resolution (never exposed to sandbox runners unless explicitly opted in).
- **Server (`packages/server`):** AES-256-GCM encryption/decryption using `server-secrets.ts` keyring, strict owner/scope checks in `data-scope.ts`, audit log entries, and `browser.v1` approval prompt events for `ask` fills.
- **Runtime (`packages/runtime`):** origin allowlist matcher, RFC 6238 TOTP generator, `browser_fill_credential` tool handler, approval wait/cancel flow, output redaction, and per-profile Chromium/Electron partition selection.
- **Desktop (`packages/desktop`):** support named persistent Electron partitions (`persist:funny-browser-profile:<id>`) alongside `persist:funny-browser-default` and ephemeral partitions in `tab-policy.ts` / `tab-manager.ts`.
- **Client (`packages/client`):** Settings management UI for browser credentials & profiles, project profile selector, `🔑` origin-filtered autofill menu in `BrowserUrlBar`, and in-panel approval banner (outside `WebContentsView`, freezing the native tab cleanly when needed).
