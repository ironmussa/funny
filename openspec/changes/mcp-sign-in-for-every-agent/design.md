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

Not tried: Gemini, Grok, Codex or pi through a relay, and any real server.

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

- Requests: it passes the body and the MCP headers (`Accept`, `Content-Type`, `Mcp-Session-Id`, `MCP-Protocol-Version`, `Last-Event-ID`) and sets `Authorization`. Nothing else of the agent's request goes out.
- Answers: status, body and the same MCP headers, streamed as they come. `Set-Cookie` and `WWW-Authenticate` are dropped, so that no agent starts a sign-in of its own against the relay.
- A `401` from the server renews the token and repeats the request once. A second `401` ends the connection, and the agent gets an error that says to sign in again in funny.
- Requests go through `safeFetch`, as the sign-in does today, and are never redirected.

Alternative: give each agent the token as a header, fresh at each start. Rejected: a header cannot change in a running agent for most providers, and the token would sit in every agent's process.

### D3. Which servers an agent gets

At each start, `agent-tooling.ts` asks the server for the connections of the thread's owner in its project, and adds each active one with its own name and the relay's address. The name stays the same so that saved permission rules (`mcp__<name>__*`) keep working.

- **Claude and Codex:** a server that the user turned off stays off. When the configured server of that name has another URL than the connection, the connection is not used: a repository can change `.mcp.json`, and the user agreed to one address only.
- **Other agents:** they have no list of their own, so they get every active connection.
- **Threads without project servers** (`offersProjectMcp`: orchestrators, read-only threads) get none, as today.
- A provider that does not support HTTP servers gets none (`filterACPMcpServers` drops them already).

### D4. What is stored

`mcp_connections`, unique by user, project and server name: the server's URL and `resource`, the token endpoint, the client id, the scope, the expiry, and the access token, the refresh token and the client secret encrypted with the keyring. Its `state` is `active` or `ended`. A lease (`lease_id`, `lease_until`) marks a renewal in progress. Transitions are compare-and-set writes in one file, listed in `docs/architecture/state-machines.md`.

### D5. The runner renews, the server decides who

The runner makes the request to the token endpoint, as it does at sign-in. The address comes from a third party, and the central server should not send requests to addresses that users choose. The lease is the server's, because a user may have several runners and a refresh token often works only once.

| Operation                   | Sends                                                | Gets                                                                                              |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `data:list_mcp_connections` | the thread                                           | ids, names and URLs of the active ones; no token                                                  |
| `data:get_mcp_token`        | the thread, the connection, a token that was refused | the token; or, for the caller that takes the lease, what it needs to renew; or "wait"; or "ended" |
| `data:save_mcp_connection`  | a new sign-in, or a renewal with its lease           | whether it was stored                                                                             |

- The three are refused to sandbox runners (`sandbox: 'never'`), and answer only the runner of the thread's owner while the owner holds `steer`, like `resolveThreadSecrets`.
- A token with less than five minutes left is renewed before use. The runner keeps it in memory only.
- `invalid_grant` ends the connection. A network failure releases the lease, and the old token is used while it lasts.
- `save_mcp_connection` is not a persistent operation: the runner's outbox is on disk and would hold tokens. If the runner stops between the renewal and the save, the refresh token may be lost and the user signs in again.

### D6. The sign-in

The flow of today stays, with its server-bound `state`, its confirmation of foreign hosts and its callback, which works on a remote runner. It changes in three points: it registers with `grant_types: ['authorization_code', 'refresh_token']`, it stores the result with `save_mcp_connection`, and it no longer writes the header. If the user's Claude configuration has an `Authorization` header for that server, it is removed after the sign-in is stored; other headers stay.

A server that gives no refresh token works until its token expires. The settings say so.

### D7. What the user sees

The MCP settings show, for each server, `Signed in`, `Signed in until <time>` (no refresh token) or `Sign in again`, and a **Sign out** action. Signing out deletes the row; the relay refuses the next request. Every sign-in, end and sign-out is audited, without tokens.

## Risks / Trade-offs

- [Other people reach the server through the owner's agent: a steer sharee's message, or a prompt injection] → True today for Claude, and now for every agent. The share dialog says it. Agents ask for approval of these tools as their permission mode says; Codex approves MCP tools by itself outside plan mode.
- [A provider treats the relay differently from the real server] → Each provider is tried before the change is called done (task 5.2). funny's own servers already work through the same listener.
- [A `claude` started in a terminal no longer has the header] → It signs in with its own `/mcp`. The header would have expired anyway.
- [All tokens are in one database] → Encrypted with the keyring, like the GitHub tokens, and never answered to a browser.

## Migration Plan

Deploy the server first, then the runners. An older runner signs in as today. A newer runner that meets an older server gets "operation is not allowed" and starts agents without the connections. Rollback: the table is unused by the previous version.

## Open Questions

- Does a real server behave like the local ones? Task 1.1 answers it before the rest is built.
