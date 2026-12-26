# Tasks

## 1. A first path, end to end

- [x] 1.1 With a throwaway relay and one real server the user signs in to, verify that Claude, Codex, Antigravity and pi each list its tools and call one; write what each needs in the design before going on
- [ ] 1.2 The same for Gemini, with an account its CLI accepts, and Grok, where it is installed
- [ ] 1.3 Write a local MCP and authorization server as a test fixture: short access tokens, refresh tokens that work once, streamed answers, and protocol `2026-07-28` with its required `Mcp-Method` header

## 2. Storage

- [ ] 2.1 Migration in both dialects: drop `mcp_oauth_tokens`, create `mcp_connections` (D4); verify with the migrated test database on SQLite and PostgreSQL
- [ ] 2.2 The store with its compare-and-set transitions, in place of `mcp-oauth-repository.ts`; verify that two renewals at once give one lease, that a lapsed lease can be taken, and that an ended connection stays ended
- [ ] 2.3 The three operations of D5; verify the refusals: a sandbox runner, another user's runner, a thread of another project, an owner without `steer`

## 3. The relay

- [ ] 3.1 The route and its forwarding (D2); verify headers in both directions (`Mcp-Method` and `Mcp-Name` among them), a `404` for `/.well-known/oauth-*`, a streamed answer, a redirect, and a thread of another project
- [ ] 3.2 Renewal before expiry and after a `401`; verify against the fixture with four agents at once that no refresh token is used twice, and that a refused renewal ends the connection
- [ ] 3.3 Metrics for requests, renewals and ended connections, without names or URLs as attributes

## 4. Sign-in and starts

- [ ] 4.1 Change the sign-in (D6); verify the grant types, that no token is written to a file or a log, and that only the `Authorization` header is removed
- [ ] 4.2 Add the connections to each start (D3); verify with a table: each provider, a server turned off, another URL, a read-only thread, an orchestrator
- [ ] 4.3 List and sign out over tRPC, and the states of D7 in the settings, in en, es and pt, with the `settings-index.ts` entry if one is needed; verify with stories and component tests

## 5. Checks

- [ ] 5.1 Update `openwiki/architecture/agent-execution.md`, `CLAUDE.md` and `docs/architecture/state-machines.md`; run `bun run lint`, `bun run typecheck` and the shared, server, runtime and client suites
- [ ] 5.2 On an isolated instance, sign in once to a real server and use it from Claude, Codex, Antigravity, pi, Gemini and Grok, then again after the access token expired, with one agent running throughout
- [ ] 5.3 Repeat the sign-in with a runner on another machine
