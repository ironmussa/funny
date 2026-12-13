# Design: Browser Credentials Vault and Named Browser Profiles

## Context

Funny already has three building blocks we can compose cleanly without inventing parallel security systems:

1. **Encrypted secret storage & redaction** (`packages/shared/src/lib/crypto.ts`, `packages/shared/src/project-secrets.ts`, `packages/server/src/lib/server-secrets.ts`): AES-256-GCM rotatable keyring, write-only APIs, `createSecretRedactor`, and `data:*` scope enforcement in `packages/server/src/services/data-scope.ts`.
2. **Browser automation & panel protocol** (`packages/runtime/src/services/browser-automation/`, `packages/runtime/src/services/browser-session-manager.ts`, `protocol/browser/v1/interactive.proto`): Playwright-driven sessions shared between agent and panel, with `browser.v1` protobuf events for dialogs/controller/state.
3. **Electron embedded browser** (`packages/desktop/src/embedded-browser/tab-policy.ts`, `tab-manager.ts`, `packages/desktop/src/relay/cdp-relay.ts`): persistent `WebContentsView` tabs isolated from the funny UI `WebContents`, plus an overlay registry (`browser-overlay-registry.ts`) that freezes native tabs when funny UI menus/dialogs appear on top.

## Goals / Non-Goals

**Goals:**

- Keep plaintext passwords and TOTP seeds out of the LLM context, tool arguments, tool outputs, browser storage, and logs.
- Enforce origin allowlist checks strictly on the runner/server side using the live tab URL read from Playwright/CDP.
- Render credential fill approvals inside funny's own Browser Panel UI (outside `WebContentsView`) so webpages cannot spoof or click them.
- Support both personal credentials (user-owned) and optional project credentials (e.g. shared staging accounts).
- Support named persistent cookie profiles per project in both Electron (`persist:funny-browser-profile:<id>`) and headless Chromium.

**Non-Goals (v1):**

- Automatic interception/capture of HTML form submits.
- Passkeys / WebAuthn emulation or OS keychain integration.
- Cross-device cookie sync (cookies remain local to each runner/desktop profile; credentials live in funny's server vault).

## Decisions

### 1. Data model (`packages/shared/src/db/schema.{sqlite,pg}.ts`)

- **`browser_profiles` table:**
  - `id` (text PK, nanoid), `user_id` (text FK), `name` (text, unique per user), `created_at`, `updated_at`.
  - Reserved virtual profile id `'default'` represents the built-in shared profile (no row required).
- **`projects.browser_profile_id`** (nullable text FK -> `browser_profiles.id` `ON DELETE SET NULL`): when null, uses `'default'`.
- **`browser_credentials` table:**
  - `id` (text PK), `user_id` (text FK — owner), `project_id` (nullable text FK — null for personal, non-null for project-scoped), `name` (text), `origins_json` (JSON string array of normalized origin patterns), `username` (text), `password_enc` (text — AES-256-GCM ciphertext), `totp_secret_enc` (nullable text — AES-256-GCM ciphertext), `policy` (`'ask' | 'auto'`, default `'ask'`), `allow_sandbox` (boolean, default `false`, only allowed when `project_id` is non-null), `created_at`, `updated_at`.
- **Shared validation (`packages/shared/src/browser-credentials.ts`):**
  - Origin pattern validator: allows `https://<host>[:port]`, `http://localhost[:port]`, `http://127.0.0.1[:port]`, and HTTPS subdomain wildcard `https://*.<domain>[:port]` (requiring at least 2 domain labels after `*.`, e.g. `*.aws.amazon.com`, never `*.com` or `*`).
  - `matchesAllowedOrigin(liveUrl: string, patterns: readonly string[]): boolean`: parses `liveUrl` with `new URL()`, checks exact scheme + port + host match, or suffix subdomain match for `*.domain` (strictly requiring a leading dot boundary so `aws.amazon.com.evil.com` never matches).
  - `generateTotpCode(base32Secret: string, nowMs?: number): string`: pure RFC 6238 HMAC-SHA1 6-digit 30-second TOTP helper using Web Crypto / `node:crypto` (no heavy dependency needed).

### 2. Data channel & runner isolation (`runner-data-operations`, `data-scope.ts`)

Add two declared operations to `@funny/shared/runner-data-operations`:

- **`data:list_browser_credentials`** (metadata only: `{ id, name, origins, hasTotp, policy }`):
  - Scoped to the thread's owner + optional thread project.
  - Sandbox runners receive only project credentials with `allow_sandbox = true` (never personal credentials).
- **`data:resolve_browser_credential`** (returns `{ username, password, totpSecret? }` for ONE `credentialId` + `verifiedOrigin`):
  - Server re-verifies: (a) actor owns/can access the credential in scope for `threadId`, (b) sandbox runners are refused for personal or non-`allow_sandbox` credentials, (c) `matchesAllowedOrigin(verifiedOrigin, credential.origins)` passes on the server too (defense-in-depth), (d) when `policy === 'ask'` and `source === 'agent'`, requires a short-lived server-issued `approvalToken` minted only when the user clicks **Fill** in funny's UI.
  - Audited with `browser_credential.resolve` (never logging values).

### 3. Approval flow & `browser.v1` events

- Add `BrowserSessionCredentialPrompt` (server -> client) and `BrowserSessionCredentialDecision` (client -> server) to `protocol/browser/v1/interactive.proto` (additive fields, backward-compatible).
- When the agent calls `browser_fill_credential({ credentialName, usernameRef?, passwordRef?, totpRef? })`:
  1. Runner reads `liveUrl = page.url()` from Playwright and checks `matchesAllowedOrigin(liveUrl, meta.origins)`. On mismatch, fails immediately without contacting the server or prompting the user.
  2. If `meta.policy === 'ask'`, runner emits `browser-session:credential-prompt` `{ requestId, credentialId, credentialName, origin, hasTotp }` and awaits decision (timeout 120s).
  3. Client displays an inline banner at the top of `BrowserPanel` (above `BrowserViewport`, outside `WebContentsView`, so it does not even need to cover the webpage or can freeze if opened as a popover).
  4. User clicks **Fill** → server mints a single-use `approvalToken` bound to `(userId, threadId, credentialId, origin, requestId)` and forwards the decision to the runner.
  5. Runner calls `data:resolve_browser_credential` with `approvalToken`, fills the target refs via Playwright (`locator.fill(...)`), registers the filled secret values in the session's `SecretRedactor`, and returns `{ ok: true, filled: ['username', 'password'] }`.
- When the user clicks a credential in the Browser Panel `🔑` menu (`source === 'user'`), the client already expresses explicit user intent, so the server mints the single-use token directly and the runner fills detected `input[type="email"]/input[name*="user"]`, `input[type="password"]`, or the currently focused input (for TOTP).

### 4. Named browser profiles across Electron and headless Chromium

- **Electron (`packages/desktop/src/embedded-browser/`):**
  - Extend `tab-policy.ts` with `persistentPartitionForProfile(profileId?: string)`: returns `'persist:funny-browser-default'` when unset/`'default'`, or `'persist:funny-browser-profile:' + sanitizeProfileId(profileId)` for named profiles.
  - Extend `CdpRelayServer` / `EmbeddedTabManager` so `Target.createBrowserContext` (or a `Browser.getProfileContext` / partition hint on context creation) can map a profile ID to a persistent Electron `Session`, while keeping ephemeral contexts in-memory (`funny-browser-ephemeral:<id>`).
  - Add a cleanup hook to clear storage when a named profile is deleted.
- **Headless Chromium (`packages/runtime/src/services/browser-automation/browser-host.ts`):**
  - Store persistent profiles under `<dataDir>/browser-profiles/<userId>/<profileId>/` (keeping existing `<userId>/default` backward-compatible).

## Risks / Trade-offs

- **Origin mismatch on multi-step SSO redirects (e.g. AWS SSO -> `*.awsapps.com` -> `*.aws.amazon.com`):** Users may need to list both origins on a credential. Mitigation: the Browser Panel's `+ Save credential for this site` and `origins` editor make adding the current origin 1 click.
- **Prompt injection attempting to read filled values via `browser_evaluate`:** Mitigation: every filled password/TOTP is added to the session's in-memory `SecretRedactor` (applied to `browser_snapshot` and `browser_evaluate` results) and password inputs are never echoed in snapshots.
- **TOTP clock drift:** Standard 30-second RFC 6238 window works with system clock; runner computes TOTP right before typing so it is fresh.

## Migration Plan

- Additive DB migration (`browser_profiles`, `browser_credentials`, nullable `projects.browser_profile_id`). Existing installations default to `default` profile with zero breaking changes.
- Additive `browser.v1` protobuf messages + updated descriptor/fingerprint.
