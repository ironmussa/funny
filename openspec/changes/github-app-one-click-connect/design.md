# Design

## Context

See proposal.md for the motivation. What shapes the approach:

- The App comes from GitHub's manifest flow (`githubApp.startManifest`, then the REST callback) or from server variables. The manifest conversion already answers `client_id` and `client_secret`; funny drops both today.
- `accessCapToken` picks the credential that caps an App token: the project's token for its owner, else the user's PAT. Sandboxes, the factory, the issue tools and backup cleanup all go through it.
- The session cookie is `SameSite=Strict`, so a request GitHub redirects to carries no session.
- A sandbox runner asks for its token at every agent start (`prepareAgentGithub`), so a thread that lacked GitHub gets it with its next message.

Facts from GitHub's documentation (read 2026-12-23):

- `request_oauth_on_install` in a manifest starts the authorization right after the installation, and GitHub returns to the App's **first** callback URL.
- A user access token reaches only what both the user and the App reach. It lasts 8 hours; its refresh token lasts 6 months and works once. **Refreshing also ends the previous access token.**
- A private App installs only on the account that owns it, and only members of an owning organization can authorize it.
- The `installation_id` GitHub sends back can be forged.

Checked with a throwaway App on a personal account (2026-12-23, task 1.1):

- The installation page shows one **Install & Authorize** button. GitHub then returned with `code`, `installation_id`, `setup_action=install` and the `state` given to the installation page.
- The second authorization, with its own `state` and PKCE, came back in 0.3 seconds: no page shown, no click.
- `GET /repos/{repo}` with the user access token answers the user's own role: `admin` on a covered private repository although the App could only read it, and `pull` only on a public repository of others.
- The token lasted 8 hours and its refresh token 182 days.
- An App created on a personal account did not list the user's organization repositories, so the account has to be right before the App is created (Decision 5).
- Not checked: an organization member who may only request the installation, and `GET /repos` on a covered repository where the user can only read.

## Goals / Non-Goals

**Goals:**

- A new admin connects with one click in funny and two confirmations on GitHub.
- The same component serves self-hosted and hosted servers.
- A user's connection cannot be attached to another user's account.

**Non-Goals:**

- Sending the user access token to any runner. A refresh would end the token a running agent holds, and a sandbox must never have it. A later change can give general runners capped installation tokens instead.
- Changing what an App token may do, or the owner cap itself.

## Decisions

### 1. One trip: create, install, authorize

```mermaid
sequenceDiagram
  actor U as User
  participant F as funny
  participant G as GitHub
  U->>F: Connect GitHub
  F->>G: Pre-filled App (manifest)
  U->>G: Create GitHub App
  G->>F: One-time code (manifest callback)
  F->>F: Store App and client secret, encrypted
  F->>G: Installation page
  U->>G: Pick repositories, Install & Authorize
  G->>F: /github/callback
  F->>G: Authorize with state and PKCE
  G->>F: /github/callback (already authorized)
  F->>U: Back where they started, connected
```

The manifest sets `request_oauth_on_install: true` and `callback_urls: [<origin>/github/callback]`.

GitHub starts that authorization itself. It carried the installation's `state` when checked, but its documentation does not promise it, and that `code` has no PKCE. So the first return is treated only as "installed": its `code` is discarded, and funny immediately starts its own authorization with a `state` and PKCE. GitHub passes the already authorized user straight through, so the user sees nothing of it.

_Alternatives._ Accepting a code without `state` saves a redirect but allows a forged connection. Keeping `setup_url` and authorizing afterwards costs one more confirmation.

### 2. The return is finished by the signed-in page, not by a public route

`/github/callback` is a client page. It removes the code from the address bar and calls `githubConnection.complete({ code, state })`, a same-site request that carries the session. The server requires that the `state` was issued to that same user, is unused and less than ten minutes old, and exchanges the code with the PKCE verifier it kept.

This stops an attacker from sending a victim their own authorization link and receiving the victim's GitHub access: the victim's session is not the one that started it.

_Alternative._ A public callback that trusts `state` alone, like the manifest one. That is acceptable there because the result is the server's App; here it is a person's credential.

### 3. The connection is its own table, not a provider key

`github_connections`, one row per user: App ID, GitHub user ID and login, encrypted access and refresh tokens, both expiries, `state`, and a refresh lease.

- States: `active`, `expired` (the refresh token ended or was refused) and `revoked` (GitHub refused the token as revoked, or sent `github_app_authorization`). Only a new connect returns to `active`. The transitions are one table, written with a compare-and-set, as `docs/architecture/state-machines.md` asks.
- Refresh tokens work once, so two server processes must not both refresh. A process takes the lease by compare-and-set; the others wait for the new row. A lost lease expires after 30 seconds.
- A network failure or a 5xx leaves the state unchanged and is tried again on the next use.
- Rows belong to one App. Replacing or disconnecting the App deletes them. Deleting a user deletes theirs.

_Alternative._ Saving it as the `github` provider key. That key is handed to the user's runners and has no expiry or refresh, and it would overwrite a saved PAT.

### 4. Which credential caps a user's access

`accessCapToken` keeps being the only place that decides, in this order: the project's token (only for the project's owner, an explicit choice), the user's active connection, the user's PAT. All three are that same user's access, so moving down the list never borrows another person's.

A user access token also answers "not found" for a private repository the App is not installed on (a public one answers, and minting then fails with the existing `not-installed`). funny cannot tell that from "no access" without revealing that a private repository exists, so both become one answer, `not-reachable`: "The App cannot reach this repository with your account", with a button to choose repositories. The cap reads the repository's `permissions` with `GET /repos/{repo}`, as today: they are the user's own role with this kind of token too.

### 5. The account and the name are proposed, not asked

- Started from a project, funny reads the repository owner with GitHub's public `GET /users/{owner}` (no token; through the gateway) to know whether it is an organization, and creates the App there. Without a project, or when that read fails, it offers the personal account and an organization field, as now.
- If the App lives on another account than the repository, the screen says so and links to the App's settings to make it public. GitHub offers no API for this.
- The name is `funny-<host>-<4 random characters>`, at most 34 characters.
- `public` is false, except when the server already has more than one user. Then a "Other people on this server will connect too" checkbox is shown, ticked. A public App can be installed by strangers, but this gives them nothing: tokens are minted only for a funny user's own access, and webhooks only act on repositories the server already works on.

### 6. Hosted server: same component, no create step

With the App in server variables, `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` enable the connection. The operator registers `<origin>/github/callback` in the App. The App is then never created from the interface; users see "Authorize" and "Choose repositories".

An App connected by its ID and key may add its client secret in the same form. The client ID is read from `GET /app`.

### 7. One status decides what the button does

`githubConnection.status({ projectId? })` answers one next step, and the server decides it: `create-app` (admin), `add-client-secret` (admin, an App connected before connections existed), `ask-admin`, `authorize`, `choose-repositories`, `waiting-approval`, `ready`. The settings page, the sandbox choice, the factory and the thread card render that answer; none derives it again. With a `projectId` it requires access to the project.

`waiting-approval` covers an organization member who may only request the installation: GitHub sends the request to an owner and returns with `setup_action=request`. funny remembers it for that user and repository until the App reaches it or the user retries.

Where the user came from travels in the stored `state` as an in-app path (never a full URL), so the trip ends there.

## Risks / Trade-offs

- [GitHub stops passing an authorized user straight through] → The user sees one more confirmation; nothing breaks.
- [Organization rules block Apps or need an owner's approval] → `waiting-approval` says who must act. funny cannot shorten it.
- [GitHub asks for a password or two-factor code before creating an App] → Outside funny's control. The click count is for a signed-in user GitHub does not challenge.
- [funny's client secret leaks] → Encrypted like the private key, never returned by an API, and useless without a user's code and the PKCE verifier.
- [A connection expires unused for six months] → The next step becomes `authorize`, one click. A running factory shows the reason instead of failing silently.
- [The origin changes, for example a new domain] → The callback is no longer registered and GitHub refuses it. The settings page compares both origins and links to the App's settings.

## Migration Plan

1. Land by pull request and deploy the server. The migration only adds a table.
2. Existing Apps and PATs keep working unchanged; the new button appears as an option.
3. Hosted server: create one public App, set the four variables, then try it with an account that is not the operator's.

Rollback: deploy the previous server. It ignores the new table and settings, and PATs still work. Users who connected without a PAT lose GitHub in sandboxes until the new version returns.
