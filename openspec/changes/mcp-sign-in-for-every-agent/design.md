# Design

## Context

See proposal.md for the motivation. What exists today:

- `agent-mcp-http.ts` serves funny's own MCP servers on the runner's loopback address, with one token per thread. Every provider that supports HTTP servers already receives them through `agent-tooling.ts`.
- `loadProjectMcpServers` gives project servers to Claude (only when its folder is not the project's, since Claude reads its own configuration there) and Codex. `listMcpServers` answers an empty list for the rest.
- `user-connection.ts` keeps each user's GitHub connection fresh under a lease, so that one process renews it at a time.

Tried on 2026-12-25 with local servers, Claude Code 2.1.332 and throwaway configuration directories:

| Question                                                                                    | Result                                                                              |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| A server given at start has the name of one in the user, local or `.mcp.json` configuration | The given one is used in the three cases, and the configured one is never contacted |
| A fixed header with an expired token (funny today)                                          | `failed`; Claude Code tries nothing else                                            |

Tried on 2026-12-25 with Linear's MCP server: one sign-in with the `read` scope, and a throwaway relay on loopback that added the `Authorization` header. No agent had a token.

| Agent               | How it was started                  | Listed the 55 tools | Called a tool                                                                          |
| ------------------- | ----------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
| Claude Code 2.1.332 | its CLI                             | yes                 | yes                                                                                    |
| Codex 0.162.1       | `codex exec`                        | yes                 | yes (it chose another read tool than the one asked for)                                |
| Antigravity 1.6.3   | ACP, as funny does                  | yes                 | yes, after its ACP permission request                                                  |
| pi                  | funny's `connectMcpTools`, no model | yes                 | yes                                                                                    |
| Gemini CLI 0.70.0   | its CLI; ACP refused the session    | yes (CLI)           | no: Google no longer serves this client to individual accounts, so its model never ran |
| Grok                | not installed                       | not tried           | not tried                                                                              |

What the relay needs, from the same runs:

- Claude Code and Antigravity speak protocol `2026-07-28`: they start with `server/discover` instead of `initialize`, and send `Mcp-Method` and `Mcp-Name`. Linear answers `400` when `Mcp-Method` is missing.
- Codex, Gemini and pi start with `initialize`. Linear gives no `Mcp-Session-Id`, and answers `GET` with `405`; Gemini and pi send that `GET` and go on.
- Linear answers in JSON or as an event stream, depending on the protocol version.
- Antigravity asks the relay for `/.well-known/oauth-protected-resource`, with and without the path. A `404` lets it go on without a sign-in.
- The access token lasts about 24 hours, and a refresh token comes with it. Renewal was not tried.

Not tried: a tool call from Gemini, anything from Grok, a renewal, and a server other than Linear.

## Goals / Non-Goals

**Goals:**

- One sign-in per server and project, for every agent and every machine of the user.
- A token never reaches an agent, a configuration file, a log or a browser.

**Non-Goals:**

- Sharing a sign-in between members. Each one signs in with their own account.

## Decisions

### D1. funny keeps the sign-in, not each provider's CLI

`claude mcp login` was tried too: it stores and renews tokens well, also with four sessions at once and in worktrees. Codex has a similar command. It is less code, but the user would sign in once per agent and per machine, and Gemini, Grok and pi would still have nothing. Rejected because the user wants the servers in every agent.

### D2. A relay, not a header

`mountAgentHttpRoute` gets a route `/mcp-remote/<connectionId>` on the loopback listener. It takes the thread's existing token, checks that the connection belongs to the thread's owner and project, and forwards the request to the connection's stored URL.

- Requests: it passes the body and the MCP headers (`Accept`, `Content-Type`, `Last-Event-ID` and every `Mcp-*` header, since newer protocol versions add some and servers require them) and sets `Authorization`. The other headers configured for the server (a tenant, a team) are added by the relay, which knows them from the agent's start; one whose value names a variable is left out, since only the agent's CLI expands it. Nothing else of the agent's request goes out.
- Addresses: a token goes only to an `https` server or token endpoint, or to this machine (`mayCarryCredentials`), checked at the start of the sign-in, on the server and before each request.
- Answers: status, body and the same MCP headers, streamed as they come. `Set-Cookie` and `WWW-Authenticate` are dropped, so that no agent starts a sign-in of its own against the relay.
- The listener answers `404` to `/.well-known/oauth-*`, for the same reason.
- `GET` and `DELETE` are forwarded too, and a `405` is passed on as it is.
- A `401` from the server renews the token and repeats the request. A `401` to a token that was just renewed ends the connection.
- What the relay cannot do, it says as the JSON-RPC answer of the agent's request (`403` or `502` when there is none), never as a `401`: an agent would start a sign-in of its own. An ended connection says to sign in again in funny.
- Requests go through `safeFetch`, as the sign-in does today, and are never redirected.

Alternative: give each agent the token as a header, fresh at each start. Rejected: a header cannot change in a running agent for most providers, and the token would sit in every agent's process.

### D3. Which servers an agent gets

At each start, `agent-tooling.ts` asks the server for the connections of the thread's owner in its project, and adds each active one with its own name and the relay's address. The name stays the same so that saved permission rules (`mcp__<name>__*`) keep working.

- **Claude and Codex:** a server that the user turned off stays off. When the configured server of that name has another URL than the connection, the connection is not used: a repository can change `.mcp.json`, and the user agreed to one address only.
- Claude gets the relay's entry also in the project directory, where it reads its own configuration: the table of the context shows that the given entry wins.
- **Other agents:** they have no list of their own, so they get every active connection.
- **Threads without project servers** (`offersProjectMcp`: orchestrators, read-only threads) get none, as today.
- A provider that does not support HTTP servers gets none (`filterACPMcpServers` drops them already).

### D4. What is stored

`mcp_connections`, unique by user, project and server name: the server's URL and `resource`, the token endpoint, the client id, the scope, the expiry, and the access token, the refresh token and the client secret encrypted with the keyring. Its `state` is `active` or `ended`; an ended one keeps no credential. A lease (`lease_id`, `lease_until`, 30 seconds) marks a renewal in progress. `lease_until` without `lease_id` marks one that just failed to reach the authorization server, so that nobody asks again for 15 seconds.

The table takes the place of `mcp_oauth_tokens`, which was never written: the runner's service for it did nothing. A sign-in again to the same address keeps the row's id; one to another address gets a new id, so that an agent that was given the first is not moved to the second. Transitions are compare-and-set writes in one file, on the lease or on the encrypted access token, which differs at each write even when the server gives the same token again, listed in `docs/architecture/state-machines.md`.

### D5. The runner renews, the server decides who

The runner makes the request to the token endpoint, as it does at sign-in. The address comes from a third party, and the central server should not send requests to addresses that users choose. The lease is the server's, because a user may have several runners and a refresh token often works only once.

| Operation                   | Sends                                                                            | Gets                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `data:list_mcp_connections` | the thread                                                                       | ids, names and URLs of the active ones; no token                                                  |
| `data:get_mcp_token`        | the thread, the connection, a token that was refused                             | the token; or, for the caller that takes the lease, what it needs to renew; or "wait"; or "ended" |
| `data:settle_mcp_renewal`   | the thread, the lease, `renewed` with the new tokens, `refused` or `unreachable` | whether the lease was still the current one                                                       |
| `data:save_mcp_connection`  | a new sign-in                                                                    | its id                                                                                            |

- The four are refused to sandbox runners (`sandbox: 'never'`), and answer only the runner of the thread's owner while the owner holds `steer`, like `resolveThreadSecrets`.
- A token with less than five minutes left is renewed before use. The runner keeps nothing: it asks the server for each request it relays, so a sign-out counts at the next one.
- `invalid_grant` ends the connection. A network failure releases the lease, and the old token is used while it lasts.
- `settle_mcp_renewal` and `save_mcp_connection` are not persistent operations: the runner's outbox is on disk and would hold tokens. If the runner stops between the renewal and the save, the refresh token may be lost and the user signs in again.

### D6. The sign-in

The flow of today stays, with its server-bound `state`, its confirmation of foreign hosts and its callback, which works on a remote runner. It changes in three points: it registers with `grant_types: ['authorization_code', 'refresh_token']`, it stores the result with `save_mcp_connection`, and it no longer writes the header. An `Authorization` header that an earlier sign-in wrote to the project's own entry for that server is removed before the sign-in is stored, so that a later sign-out leaves no older token; if it cannot be removed the sign-in fails, and it is put back if the sign-in cannot be stored. Other headers, and an entry for all projects, stay.

A server that gives no refresh token works until its token expires. The settings say so.

### D7. What the user sees

The MCP settings show, for each server, `Signed in`, `Signed in until <time>` (no refresh token) or `Sign in again`, and a **Sign out** action. An HTTP server whose check failed offers a sign-in too, since an expired header shows as a failure. Sign-ins that no server of the chosen agent stands for (another address, another agent's server) are listed apart, so that they can be signed out. Signing out deletes the row; the relay refuses the next request. Every sign-in, end and sign-out is audited, without tokens.

## Risks / Trade-offs

- [Other people reach the server through the owner's agent: a steer sharee's message, or a prompt injection] → True today for Claude, and now for every agent. The share dialog says it. Agents ask for approval of these tools as their permission mode says; Codex approves MCP tools by itself outside plan mode.
- [A provider treats the relay differently from the real server] → Each provider is tried before the change is called done (task 5.2). funny's own servers already work through the same listener.
- [A `claude` started in a terminal no longer has the header] → It signs in with its own `/mcp`. The header would have expired anyway.
- [All tokens are in one database] → Encrypted with the keyring, like the GitHub tokens, and never answered to a browser.

## Migration Plan

Deploy the server first, then the runners. An older runner signs in as today. A newer runner that meets an older server gets "operation is not allowed" and starts agents without the connections. Rollback: the table is unused by the previous version.

## Open Questions

- Does Linear's refresh token work only once? Task 5.2 answers it; the lease of D5 assumes that it does.
