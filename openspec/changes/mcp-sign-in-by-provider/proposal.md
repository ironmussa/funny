# Proposal

## Why

Signing in to an MCP server from funny stops working when the access token expires, often within hours, and the user has to sign in again (issue #728).

funny runs the sign-in itself, writes the access token into the Claude configuration as a fixed `Authorization` header, and drops the rest: the call that should store the refresh token does nothing on the runner (`upsertToken() {}`), and funny never asks for a refresh token when it registers.

The user decided that tokens must be stored and renewed. Claude Code already does both. A test with a local server showed that the fixed header is what prevents it: with one, an expired token makes the server `failed`, and Claude Code tries nothing else.

## What Changes

- **funny starts the provider's own sign-in** (`claude mcp login`) on the user's runner, shows its page in the browser and hands the result back. Claude Code stores the tokens and renews them.
- **Signing in removes the fixed `Authorization` header** funny wrote before.
- **When the runner is another machine**, the page the browser returns to does not load. The user copies its address into funny to finish.
- **funny's own OAuth flow is removed**: the client registration, the token exchange, the unused table and its repository, and the public callback route with the one path that reaches a runner without a signed-in user.

A token typed by hand (`Set token`) keeps working as today: it is a fixed header, and it is not renewed.

Not included: signing in to Codex's servers from funny (`codex mcp login` has the same options, and is not tested yet), and sandbox threads.

## Capabilities

### New Capabilities

- `mcp-server-sign-in`: how a user signs in to an MCP server from funny, who keeps the tokens and how the sign-in ends on a remote runner.

### Modified Capabilities

- `runner-request-isolation`: the exception for the OAuth callback goes away.

## Impact

- **Runner:** `services/mcp-oauth.ts` becomes a small service that runs the sign-in in a pseudo-terminal; `routes/mcp.ts` changes its two OAuth routes and loses the callback.
- **Server:** the callback route, its page, `mcp-oauth-repository.ts` and the callback proof in `services/runner-access/` are removed. One migration drops `mcp_oauth_tokens` in both dialects.
- **Client:** the sign-in dialog of the MCP settings, with the field for the address.
- **Users:** who signed in before signs in once more. Tokens are kept per runner machine and Claude profile, so a user with two machines signs in on each.
