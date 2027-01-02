# Proposal

## Why

Google stopped serving Gemini CLI to individual accounts on 18 June 2026 and points them to Antigravity, which funny already runs. Keeping both costs an adapter, a manifest, an API key entry and tests for a path most users can no longer use.

## What Changes

- **BREAKING**: Gemini CLI is no longer a provider: no model picker entry, no Settings toggle, no install or sign-in, no Gemini API key entry. Enterprise and paid API key users of Gemini CLI lose it too.
- It joins the retired providers: its threads stay readable, and starting one is refused, never run on another provider.
- Stored project defaults that name it are ignored. A stored helper-model setting that names it reads as not chosen, so helper generations use the default.

## Capabilities

### New Capabilities

- `retired-providers`: what happens to threads and saved settings that name a provider funny removed.

### Modified Capabilities

## Impact

- `@funny/shared`: manifests, model registry, provider keys, `KnownProvider`.
- `@funny/core`: the Gemini adapter and the `gemini-trust-folder` prelaunch are removed, and with it the manifest field `prelaunch`.
- Runner and client: provider setup, settings lists.
- No database migration. Antigravity (whose models are named Gemini) is unchanged.
