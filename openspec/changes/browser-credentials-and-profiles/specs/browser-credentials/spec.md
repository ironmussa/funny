# Browser Credentials

Encrypted, domain-bound web credentials stored in funny's server vault for 1-click user autofill and blind, origin-verified agent authentication.

## ADDED Requirements

### Requirement: Credentials are stored encrypted in funny and write-only

Browser credentials SHALL be stored in funny's server database with `password` and optional `totpSecret` encrypted at rest using the server's AES-256-GCM keyring. Once saved, plaintext `password` and `totpSecret` values SHALL NEVER be returned to any client API or UI; read APIs SHALL return only metadata (`id`, `scope`, `projectId`, `name`, `origins`, `username`, `hasPassword`, `hasTotp`, `policy`, timestamps). Browser credentials SHALL NEVER be persisted in Chromium's profile, cookies, or web storage.

#### Scenario: Creating and listing a browser credential

- **WHEN** a user creates a credential named `GitHub Personal` with origins `["https://github.com"]`, username `alice`, password, and a TOTP seed
- **THEN** the server encrypts `password` and `totpSecret` at rest using the active keyring key
- **AND** listing credentials returns `name`, `origins`, `username`, `hasPassword: true`, `hasTotp: true`, and `policy: "ask"`, without `password` or `totpSecret`

#### Scenario: Updating a credential without replacing the password

- **WHEN** a user updates only `origins` or `policy` on an existing credential and omits `password`
- **THEN** the server preserves the existing encrypted password and updates only the provided fields

### Requirement: Domain allowlist validation and origin matching

Every browser credential SHALL declare at least one allowed origin pattern (`https://host`, `http://localhost:port`, or a single-label wildcard subdomain over HTTPS such as `https://*.aws.amazon.com`). Bare wildcards (`*`, `https://*`), non-HTTP(S) schemes, and non-loopback `http://` origins for `auto` policy SHALL be rejected. Before filling any field, the runner SHALL verify that the live tab's current URL origin (read from Playwright/CDP, never from agent arguments) matches one of the credential's allowed origin patterns.

#### Scenario: Origin mismatch blocks credential fill

- **WHEN** an agent requests `browser_fill_credential` for `AWS Prod` (allowed `https://*.aws.amazon.com`) while the tab is on `https://evil.example.com`
- **THEN** the runner refuses the fill immediately without prompting the user and without fetching the secret value from the server
- **AND** returns a structured origin-mismatch error to the agent

#### Scenario: Wildcard subdomain matching is single-level and scheme-strict

- **WHEN** a credential allows `https://*.aws.amazon.com`
- **THEN** `https://us-east-1.console.aws.amazon.com` and `https://signin.aws.amazon.com` match
- **AND** `http://signin.aws.amazon.com` and `https://aws.amazon.com.evil.com` do not match

### Requirement: Blind agent credential filling with in-funny approval

The agent SHALL receive only the metadata catalog (`name`, `origins`, `hasTotp`, `policy`) for credentials in scope for the thread—never passwords or TOTP seeds. When the agent calls `browser_fill_credential` on a matching origin:

- If `policy` is `ask` (the default), funny SHALL display an approval banner inside funny's own Browser Panel UI (outside the webpage / `WebContentsView`) showing the credential name and the runner-verified tab origin with **Fill** and **Deny** actions.
- If the user clicks **Fill** (or if `policy` is `auto` and the origin matches), the runner SHALL fetch the encrypted credential on demand for that single operation, compute the current 6-digit RFC 6238 TOTP code in memory if requested, fill the targeted input elements via Playwright, and discard the plaintext values from memory.
- The tool response returned to the agent SHALL contain only `{ ok: true, filled: [...] }` and SHALL NEVER include the username, password, or TOTP code.

#### Scenario: Agent requests credential fill with ask policy

- **WHEN** the agent invokes `browser_fill_credential` for `GitHub Personal` (`policy: "ask"`) while the tab is on `https://github.com/login`
- **THEN** funny displays a banner in the Browser Panel UI stating the credential name and verified origin `https://github.com`
- **AND** no secret value is fetched from the server until the user clicks **Fill**
- **AND** after the user approves, the runner fills the targeted fields and returns `{ ok: true }` to the agent without exposing any secret value

#### Scenario: User denies a credential fill request

- **WHEN** the user clicks **Deny** on the approval banner (or the request times out)
- **THEN** the runner does not fetch or type any credential value
- **AND** returns a structured denial error to the agent

#### Scenario: Auto-fill policy on trusted staging origin

- **WHEN** a project credential `Staging Admin` has `policy: "auto"` and allowed origin `https://staging.example.com`, and the tab is on `https://staging.example.com/login`
- **THEN** the runner fetches and fills the credential without showing an approval banner and returns `{ ok: true }` to the agent

### Requirement: User 1-click autofill in the Browser Panel

When the user controls the Browser Panel (`You control` or no agent driving), the Browser Panel toolbar SHALL provide a key button (`🔑`) listing only credentials in scope whose allowed origins match the active tab's current origin. Selecting a credential SHALL fill the matching login/TOTP fields directly on the runner without copying secrets to the system clipboard. The menu SHALL also offer a shortcut to create a new credential pre-populated with the current tab's origin.

#### Scenario: Origin-filtered credential menu

- **WHEN** the user opens the Browser Panel key menu while viewing `https://github.com/login`
- **THEN** only credentials whose `origins` match `https://github.com` are listed
- **AND** clicking a credential fills the page's username/password (or focused TOTP field) directly via the runner

### Requirement: Sandbox isolation, redaction, and auditing

Sandbox runners SHALL NOT be permitted to fetch personal browser credentials. Project-scoped browser credentials SHALL only be reachable by sandbox runners if explicitly opted in per credential. Every `browser_snapshot` and `browser_evaluate` output returned to the agent SHALL pass through the secret redactor and SHALL redact `<input type="password">` values. Every credential creation, update, deletion, fill approval, fill execution, and origin-mismatch/denial event SHALL be recorded in funny's audit log without logging plaintext values.

#### Scenario: Password values are redacted from browser reads

- **WHEN** a credential has been filled into a page and the agent subsequently calls `browser_snapshot` or `browser_evaluate`
- **THEN** any occurrence of the filled password or TOTP code in the returned text is replaced with `[secret:<NAME>]`

#### Scenario: Sandbox runner cannot read personal credentials

- **WHEN** a sandbox runner attempts to request a user's personal browser credential
- **THEN** the server rejects the `data:*` operation at the data-scope boundary and logs an audit entry
