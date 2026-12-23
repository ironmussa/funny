# Proposal

## Why

Sandboxes, the issue factory and the issue tools need the deployment's GitHub App **and** a personal access token (PAT): the App mints the token, the PAT proves what the user may do. So a new user has to create a PAT by hand, paste it, find an admin settings page, pick an account, confirm the App, and install it. None of that is offered where the user needs it: a thread only says that no App is connected.

GitHub can do both in one trip. A GitHub App also signs users in, and it can ask for that authorization while it is being installed. With that, connecting takes one click in funny and two confirmations on GitHub, with no token, key or name to type.

## What Changes

- **One button, Connect GitHub.** On a server without an App it creates one, installs it on the repositories the user picks, and connects the user's account, in one trip that ends where it started. On a server that already has an App it only asks the user to authorize it, and to install it when the repository is not covered.
- **Offered where it is needed:** choosing a sandbox for a GitHub project, turning on the factory, and the thread card that today only explains the problem. The settings page stays.
- **No PAT needed for the App.** What a user may do on a repository is checked with their GitHub connection. A saved PAT still works and becomes the advanced option.
- **The right account by default.** funny proposes the owner of the project's repository, read from GitHub without a token, so nobody lists or types organizations.
- **App names stop colliding.** GitHub App names are unique across GitHub, and every local install proposes `funny-localhost`. The proposed name gets a short random suffix.
- **Every user can connect their own account,** not only admins. Creating, replacing or disconnecting the App stays with admins.
- **One public App for a hosted server.** The operator sets the App's credentials once through server variables; each customer only installs and authorizes it. The same App is not shared with self-hosted servers: that would need its private key, which opens every customer's repositories.

### Non-goals

- A central service that hands out tokens of one shared App to self-hosted servers.
- Running the factory or a sandbox without an App.
- Giving a user's GitHub connection to a runner. Local threads keep using the machine's own `git` / `gh` login or a PAT, so a new user on a remote runner still needs one of them for non-sandbox work (see design.md).
- Signing in to funny with GitHub.

## Capabilities

### New Capabilities

- `github-connection`: a user's own connection to GitHub through the deployment's App: the guided connect, where it is offered, how its credential is kept, renewed and ended, and how it decides the user's access to a repository.

### Modified Capabilities

- `sandbox-github-access`: creating the App also connects the admin's account, proposes the repository's owner and a unique name, and works with a public App configured through server variables.

## Impact

- **Server:** `trpc/ports/github-app.ts`, `routes/github-app-settings.ts`, `services/github-app/` (App config, access cap, token issuer), a new connection service and its table (one migration on SQLite and PostgreSQL), account removal.
- **API:** a new `githubConnection` tRPC group; `githubApp.startManifest` and `connectExisting` gain optional fields.
- **Client:** a shared connect component used by the settings page, the sandbox choice, the factory setup and `SandboxErrorCard`; a page GitHub returns to.
- **Configuration:** optional `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`.
- **Existing servers:** nothing breaks. An App connected before this change has no client secret stored, so its users keep using their PAT until an admin adds the secret or creates a new App.
- **Landing:** authentication and a migration, so through a pull request. Server deploy only; no runner change.
