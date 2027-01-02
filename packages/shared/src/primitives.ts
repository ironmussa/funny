/**
 * Primitive shared types — small unions and enums consumed across the
 * package. Lives outside `types.ts` so that sub-modules (`thread-machine`,
 * `models`, `types/automations`, `types/pipelines`)
 * can depend on these primitives without forming an import cycle through
 * the `types.ts` barrel.
 *
 * RULE: only put pure primitives (string-literal unions, plain enums) here.
 * No imports from `./types.js` or any sub-module, except the type `ProviderId`,
 * which the provider registry derives from its entries. No runtime values.
 */

import type { ProviderId } from './provider-descriptors.js';

// ─── Threads ────────────────────────────────────────────
export type ThreadMode = 'local' | 'worktree';
export type ThreadRuntime = 'local' | 'remote' | 'sandbox';
export type ThreadStatus =
  | 'setting_up'
  | 'idle'
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'interrupted';
export type ThreadStage = 'backlog' | 'planning' | 'in_progress' | 'review' | 'done' | 'archived';
export type WaitingReason = 'question' | 'plan' | 'permission' | 'provider_error';
export type ThreadSource =
  | 'web'
  | 'chrome_extension'
  | 'api'
  | 'automation'
  | 'ingest'
  // Started by a project's issue factory (server-owned watcher).
  | 'factory'
  // Started by a member to bootstrap a factory flow's regression_proof rules.
  | 'factory-setup'
  // Started by another agent via `funny_spawn_thread`.
  | 'agent-spawn'
  // Forked from another thread at one of its user messages (runtime `forkThread`).
  | 'fork'
  // Persistent per-user proactive briefing & coordination thread (`/pulse`).
  | 'pulse';

// ─── Agent ──────────────────────────────────────────────
/** The bundled providers funny ships with — literal union for autocomplete + exhaustiveness. */
export type KnownProvider = ProviderId | 'llm-api' | 'external';

/**
 * An agent provider id. Open at the boundary: the bundled {@link KnownProvider}
 * ids keep autocomplete, but any string is accepted so a runtime-registered /
 * runner-advertised provider (see the provider-manifest-loader change) is not
 * blocked by a compile-time union. Resolution falls through the runtime
 * `providerRegistry`; per-provider data (labels/models/limits) already resolves
 * via the manifest registry with a sane default.
 *
 * Use `KnownProvider` for exhaustive maps/switches over the bundled set.
 */
export type AgentProvider = KnownProvider | (string & {});

/**
 * funny's permission modes (provider-agnostic surface).
 *
 * Each provider adapter maps these to its own native modes:
 *
 *   funny          | claude SDK           | gemini-cli         | codex          | cursor (ACP)
 *   ───────────────┼──────────────────────┼────────────────────┼────────────────┼──────────────
 *   plan           | plan                 | plan               | read-only      | plan
 *   ask            | default              | default            | ask-on-request | ask
 *   confirmEdit    | default              | default            | ask-on-request | agent + prompt
 *   autoEdit       | bypassPermissions    | yolo (--yolo)      | full-access    | agent + auto
 *   auto           | auto (classifier)    | (n/a — Claude-only)| (n/a)          | (n/a)
 *
 * NAMING TRAP: funny's `autoEdit` is FULL BYPASS (≡ Claude `bypassPermissions`,
 * Gemini `yolo`). It is NOT the same as Claude `acceptEdits` or Gemini
 * `auto_edit`, which only auto-accept file edits but still prompt on shell.
 * funny does not currently expose an "auto-edit, prompt-on-shell" mode.
 *
 * `auto` is Claude-only (LLM classifier guards each tool call). The client
 * filters it out for non-Claude providers — see use-prompt-input-state.ts.
 */
export type PermissionMode = 'plan' | 'auto' | 'autoEdit' | 'confirmEdit' | 'ask';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type FollowUpMode = 'interrupt' | 'queue' | 'steer';

// ─── Resume reason (used by thread-machine + types barrel) ────
export type ResumeReason =
  | 'fresh' // First start, no session to resume
  | 'waiting-response' // User responded to question/plan/permission
  | 'interrupted' // Genuine resume after stop/fail/interrupt
  | 'follow-up' // New message sent after agent completed
  | 'post-merge' // Follow-up after worktree merge
  | null; // Unknown / not set
