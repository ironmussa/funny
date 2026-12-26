# Tasks

## 1. Before building

- [ ] 1.1 Find the first Claude Code version with `mcp login`, and compare it with `minimum` in `claude-code-version.json`
- [ ] 1.2 With the user, sign in to one real MCP server with `claude mcp login --no-browser`, once with the browser returning by itself and once pasting the address; verify a thread in a worktree still uses it after the access token expires. If it does not, stop and go back to D1

## 2. The sign-in on the runner

- [ ] 2.1 Turn the local server of the design into a test fixture (short access tokens, refresh tokens that work once)
- [ ] 2.2 Write the sign-in service (D2) and its three routes; verify against the fixture with the pinned Claude Code: signed in, renewed, cancelled, timed out, and another user's id answers 404
- [ ] 2.3 Accept only the return address of the sign-in in progress (D3); verify another origin, path or `state`, and a line break
- [ ] 2.4 Confirm a sign-in page on another host (D4); verify same host, another host and an address that is not a web page
- [ ] 2.5 Remove the fixed header, and restore it on failure (D5); verify other headers stay and a `.mcp.json` header is refused

## 3. The dialog

- [ ] 3.1 Show the sign-in's state, the field for the address and the errors, in en, es and pt; verify with stories and a component test

## 4. Remove funny's own flow

- [ ] 4.1 Remove the old service, the callback route and page, and the repository; verify no import is left with `bun run lint` and the fallow audit
- [ ] 4.2 Remove the callback proof from `services/runner-access/`, its type tests and its line in `CLAUDE.md`; verify `bun run typecheck:proofs` and `fitness` pass
- [ ] 4.3 Migration that drops `mcp_oauth_tokens` in both dialects; verify on SQLite and PostgreSQL

## 5. Checks

- [ ] 5.1 Run `bun run lint`, `bun run typecheck` and the runtime, server and client suites
- [ ] 5.2 On an isolated instance, sign in to a real server from the settings, start a thread that uses it, and use it again after the access token expired
- [ ] 5.3 Repeat with a runner on another machine
