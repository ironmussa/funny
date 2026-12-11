# Spike 3.1: Writable Claude Sandbox with Host Allow-List

## Summary

Reviewed `@anthropic-ai/claude-agent-sdk` sandbox configuration in `packages/core/src/agents/read-only.ts` and `packages/core/src/agents/sdk-claude.ts`.

- **Strict mode (`detectReadOnlySandboxMode() === 'strict'`):** Bubblewrap supports nested user namespaces, so the SDK enforces `filesystem: { allowWrite: [cwd] }`, `allowUnsandboxedCommands: false`, `failIfUnavailable: true`, and `network: { allowedDomains: [...allow], strictAllowlist: true }` with seccomp socket filtering.
- **Socket-denylist mode (`detectReadOnlySandboxMode() === 'socket-denylist'`):** On hosts where AppArmor blocks nested user namespaces inside bubblewrap, the sandbox uses `allowAllUnixSockets: true` paired with `filesystem.denyRead: escapeSocketPaths(uid)` while keeping `filesystem.allowWrite: [cwd]` and `network: { allowedDomains: [...allow], strictAllowlist: true }`.
- **Codex:** Only supports `sandbox_workspace_write.network_access=false` for an empty allow-list (`[]`); any non-empty allow-list fails closed via `canEnforceNetworkPolicy`.
- **Other providers:** Fail closed via `canEnforceNetworkPolicy` so a step with a declared network policy never starts with open network access.
