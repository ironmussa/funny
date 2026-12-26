# Design

## Context

See proposal.md for the motivation. Claude Code 2.1.332 has `claude mcp login <name> --no-browser`, which prints the address of the sign-in page, listens on a local port for the return, and also accepts the return address pasted into its terminal.

It was tried on 2026-12-25 with a local MCP and authorization server whose access tokens lasted 6 seconds and whose refresh tokens worked once, with a throwaway configuration directory:

| Question                                                                 | Result                                                                        |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Does it ask for a refresh token?                                         | Yes: it registers with `authorization_code` and `refresh_token`               |
| Does it renew an expired token without the user?                         | Yes, and it sends `resource` with the renewal                                 |
| Does a worktree get the sign-in, with the server injected as funny does? | Yes: the token belongs to the server's name and configuration, not the folder |
| Four sessions at once after the token expired?                           | All connected; no refresh token was used twice                                |
| A fixed `Authorization` header with an expired token (funny today)       | `failed`; no renewal and no sign-in                                           |
| The same name with another URL                                           | The token is not sent (`needs-auth`)                                          |
| The same URL under another name                                          | `needs-auth`                                                                  |
| The return address pasted in a pseudo-terminal                           | Signed in                                                                     |
| The return address sent through a pipe, without a terminal               | Exits with 1                                                                  |

Not tried: a real server, the browser returning by itself to the local port, Codex, and macOS or Windows.

## Goals / Non-Goals

**Goals:**

- A user signs in once per server and machine, and the sign-in lasts as long as the server allows.
- funny holds no MCP refresh token.

**Non-Goals:**

- Sharing a sign-in between machines or members.

## Decisions

### D1. The provider's CLI keeps the tokens

Alternative: funny stores and renews them, as #728 proposed. It needs a refresh grant at registration, a table with an owner, two runner operations with their scope rules, a lease so that two agents do not use one refresh token twice, and a way to replace the header of a session that is already running. Claude Code does all of it already. It remains the fallback if a real server shows a case the CLI cannot handle.

Alternative: keep funny's flow and give Claude Code a `headersHelper` command that asks funny for the token. Rejected: it needs the same storage and renewal, and a `claude` started outside funny would depend on the runner.

### D2. The runner drives the sign-in in a pseudo-terminal

`POST /api/mcp/oauth/start` spawns the resolved Claude executable (`resolveClaudeExecutable`) with the project's folder and Claude profile, in a pseudo-terminal, since the paste is refused without one. It reads the first `http(s)` address the command prints and answers with it and a sign-in id.

`GET /api/mcp/oauth/:id` tells the client whether it is waiting, done or failed. `POST /api/mcp/oauth/:id/return` takes the pasted address. A sign-in belongs to the user who started it, one at a time per server, and is killed after ten minutes or when the dialog closes. When it ends well, the MCP list cache is invalidated.

The address and the output carry a `state` and a code: neither is logged.

### D3. How the browser returns

The sign-in page returns to `http://localhost:<port>/callback`, where the CLI listens.

- **The runner is the user's computer:** the browser reaches it and the sign-in ends by itself.
- **The runner is elsewhere:** the page fails to load. The dialog says so from the start and offers a field for the address.

The dialog always shows the field, since funny cannot know which case applies. The runner accepts a pasted address only when its origin, path and `state` are those of the sign-in it started, and writes it as one line.

### D4. The user still confirms a foreign sign-in page

A repository's `.mcp.json` can name a malicious server that points to someone else's sign-in page. Today funny asks for confirmation when the sign-in leaves the server's host. It keeps doing so with the host of the address the CLI printed. The `resource` parameter, which ties the token to the server, is now sent by the CLI, as the test showed.

### D5. The fixed header is removed first

Before the sign-in, the runner removes `Authorization` from the server's entry in the user's Claude configuration and keeps its other headers. The old entry is put back if the sign-in fails. A header written in the repository's `.mcp.json` is not funny's to change: the sign-in is refused with a message that names the file.

### D6. What is removed

`mcp_oauth_tokens` holds nothing anyone reads, so its migration drops it. The callback route goes with `withOAuthCallbackRunner`, `mintOAuthCallbackState` and `sendOAuthCallback`, the only request to a runner that no signed-in user makes. The server is deployed first: an older runner then fails at "start" with a message that asks to update it.

## Risks / Trade-offs

- [funny reads the CLI's output, which can change] → Only the first address is read, and success is the exit code. A test runs the pinned Claude Code against a local server like the one above, so a new pinned version that breaks it fails in CI.
- [An older Claude Code has no `mcp login`] → The sign-in fails with a message that asks to update. The first version with it is found in task 1.1.
- [On Linux the tokens are in a file of the Claude profile] → As the header is today. Mode `0600`.
- [Copying an address is clumsy] → Only for a remote runner, once per server.

## Open Questions

- Does a real server behave like the test one? Task 1.2 answers it before anything is removed.
