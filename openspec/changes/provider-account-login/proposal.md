# Proposal

## Why

Signing in to Claude, Codex or Grok takes a terminal, a project and knowledge of each CLI's command, and funny offers no way to sign out. Settings > Providers does not show Claude or Codex at all.

## What Changes

- An **Accounts** section at the top of Settings > Providers for Claude, Codex and Grok: sign-in state, account (where the CLI reports it), **Sign in**, **Sign out** and an enable switch.
- Sign-in happens in a dialog, without a terminal:
  - Codex and Grok (device code): funny shows a link and a code to enter on the provider's page.
  - Claude: funny shows a link, and a field for the code the provider's page gives back.
- Claude agent execution profiles can be signed in and out one by one.
- Disabling a provider hides it from the model picker and never moves a thread to another provider.
- The "Connect" action of the provider setup dialog uses the same dialog for these three providers.

## Capabilities

### New Capabilities

- `provider-account-login`: account state, sign-in, sign-out and enablement of the Claude, Codex and Grok providers on the user's runner.

### Modified Capabilities

## Impact

- Runner: `services/provider-setup.ts`, `app/system-routes.ts`, a new sign-in service.
- Core: `agents/codex-app-server.ts` (account requests), `agents/process-factory.ts` (disabled provider handling).
- Client: `ProvidersSettings.tsx`, `ProviderSetupDialog.tsx`, the model picker, settings index.
- No database migration expected. Sandbox credentials (`claude setup-token`) are unchanged.
