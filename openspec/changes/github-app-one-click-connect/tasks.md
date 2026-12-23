# Tasks

## 1. Check GitHub's behavior first

- [x] 1.1 With a throwaway App made from the new manifest, record in design.md whether an authorized user passes through the second authorization without a click, whether `state` survives the installation, and whether `GET /repos/{repo}` answers the user's own `permissions` with a user access token. Verify: each answer is written with its date in Context.
- [ ] 1.2 With a second GitHub account that is a plain member of an organization, record what GitHub returns with when it may only request the installation, and the `permissions` of a covered repository it can only read. Verify: both answers are in design.md before 4.1 and 5.1 are finished.

## 2. App credentials

- [x] 2.1 Keep `client_id` and the encrypted `client_secret` from the manifest conversion; read `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET`; accept a client secret in `connectExisting`. Verify: tests for the three sources, for an older stored App without a secret, and that `githubApp.status` returns neither secret.
- [x] 2.2 New manifest: `callback_urls`, `request_oauth_on_install`, unique name, and `public` from the server's user count. Verify: manifest tests for localhost, a long host name and a server with several users.
- [x] 2.3 Propose the repository's owner as the App's account. Verify: tests for an organization, a personal account and a GitHub failure, with no token sent.
- [x] 2.4 Document the variables and the hosted App's settings in `.env.example` and `docs/guides/railway-deploy.md`. Verify: the callback URL and permissions listed match the manifest test.

## 3. The user's connection

- [ ] 3.1 Add `github_connections` on SQLite and PostgreSQL, its transition table and its repository with compare-and-set writes. Verify: migration tests on both databases and a test of every transition, legal and refused.
- [ ] 3.2 Start and complete: single-use `state` bound to the user, PKCE, in-app return path. Verify: tests for another user's state, a replay, an expired state, a missing state and an external return address, each storing nothing.
- [ ] 3.3 Renewal with a lease. Verify: tests with two concurrent processes (one request to GitHub), a refused refresh, a revoked token, a 5xx and an abandoned lease.
- [ ] 3.4 End connections on disconnect, user deletion, App replacement or removal, and `github_app_authorization`. Verify: a test per path, including that other users' rows stay.
- [ ] 3.5 Describe the lifecycle in `docs/architecture/state-machines.md` and the auth notes in `CLAUDE.md` and `openwiki/operations/deployment-and-auth.md`. Verify: the states listed match the code's table.

## 4. Access

- [ ] 4.1 Use the connection in `accessCapToken`, after the owner's project token and before the PAT. Verify: tests for each source, their order, and a member who never gets the project owner's access.
- [ ] 4.2 Answer `not-reachable` when a connection cannot see a repository. Verify: "not installed" and "no access" give the same answer.
- [ ] 4.3 Keep the connection off the data channel. Verify: a test that neither a general nor a sandbox runner receives it from any GitHub credential operation.

## 5. API

- [ ] 5.1 Add the `githubConnection` tRPC group (`status`, `start`, `complete`, `disconnect`) with its contract. Verify: tests for every next step, for a project the caller cannot see (404), and `bun run lint` (`fitness:trpc-api`).

## 6. Interface

- [ ] 6.1 Build the Connect GitHub component from the server's next step, with a story per step. Verify: component tests that each step shows one action, or none for `ask-admin`.
- [ ] 6.2 Add the `/github/callback` page. Verify: tests that it removes the code from the address bar, continues after an installation without `state`, and returns to the starting path.
- [ ] 6.3 Rework the GitHub App settings page around it, open the connection to every user, and move the existing App form and the PAT under Advanced. Verify: updated `GithubAppSettings` tests and `fitness:settings-index`.
- [ ] 6.4 Offer it in the sandbox choice, the factory setup and `SandboxErrorCard`. Verify: a component test per place, and that the card keeps its text for other failures.

## 7. Integration

- [ ] 7.1 Self-hosted: on a `dev:instance` with a new user and no PAT, connect from a project, then start a sandbox thread that pushes a branch and opens a pull request. Verify: it works, and the recorded clicks are one in funny and two on GitHub (plus any GitHub password prompt, written down).
- [ ] 7.2 Hosted: with a public App set through variables, connect a second GitHub account that does not own the App. Verify: it reaches its own repository and is refused on one it cannot see.
- [ ] 7.3 Run `bun run lint`, `bun run typecheck` and the server, api and client suites. Verify: all pass.
