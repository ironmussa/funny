# Proposal

## Why

Signing in to an MCP server from funny has two problems (issue #728):

- **It does not last.** funny keeps only the access token, as a fixed `Authorization` header in the Claude configuration. It never asks for a refresh token, and the call that should store one does nothing on the runner (`upsertToken() {}`). When the token expires, often within hours, the user signs in again.
- **It is only for Claude.** The header is written in Claude's configuration, also when the user signs in from Codex's servers. Gemini, Grok, pi and the other agents get no MCP server of the project at all.

The user wants one sign-in that lasts and that every agent can use.

## What Changes

- **funny stores the sign-in**, encrypted, per user and project, and renews it.
- **Agents reach the server through a relay on their own runner.** funny gives each agent a local address, as it already does for its own tools. The relay adds the current access token and forwards the request. An agent that is already running goes on working after a renewal, and no agent sees the token.
- **Every agent that takes HTTP servers gets the signed-in servers of its project**, Gemini and Grok included.
- **One sign-in works on all of the user's machines.**
- **The user can sign out** of a server, and sees when a sign-in ended.

Not included:

- MCP servers without a sign-in for agents other than Claude and Codex. They still do not get them.
- Tokens typed by hand (`Set token`): they stay a fixed header, for Claude or Codex.
- Servers with the older SSE transport, and sandbox threads.

## Capabilities

### New Capabilities

- `mcp-server-sign-in`: how a user signs in to an MCP server, how the sign-in is kept and renewed, and how agents use it.

### Modified Capabilities

None.

## Impact

- **Shared:** three runner data operations with their wire messages. The table `mcp_oauth_tokens`, which holds nothing anyone reads, is replaced by `mcp_connections` (one migration in both dialects).
- **Server:** a service that owns the connections, and a tRPC group to list them and sign out.
- **Runner:** `mcp-oauth.ts` asks for a refresh token and stores the result; a relay on the loopback listener of `agent-mcp-http.ts`; `agent-tooling.ts` adds the signed-in servers to each start.
- **Client:** the state of the sign-in, and signing out, in the MCP settings.
- **Users:** who signed in before signs in once more.
