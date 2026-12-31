// ─── Project Worktree Configuration (.funny.json) ───────

import type { CheckKind } from '../checks/classify.js';

export interface FunnyPortGroup {
  name: string;
  basePort: number;
  envVars: string[];
}

/** A managed process definition from .funny.json or Procfile */
export interface FunnyProcessConfig {
  name: string;
  command: string;
  /** Auto-restart on non-zero exit (default: true for Procfile, false for .funny.json) */
  autoRestart?: boolean;
  /** Max restarts within restartWindowSec before giving up (default: 5) */
  maxRestarts?: number;
  /** Time window in seconds for restart counting (default: 60) */
  restartWindowSec?: number;
}

/** An automation definition from .funny.json */
export interface FunnyAutomationConfig {
  name: string;
  prompt: string;
  schedule: string;
  provider?: string;
  model?: string;
  permissionMode?: string;
}

/** A `postCreate` command that names the queue it waits in. */
export interface FunnyPostCreateCommand {
  cmd: string;
  /** Queue name; default `setup`. */
  queue?: string;
}

export type FunnyPostCreateEntry = string | FunnyPostCreateCommand;

/**
 * `.funny.json` `setup` (openspec worktree-setup-queue). Values outside their
 * range fall back to the default (`resolveSetupSettings`).
 */
export interface FunnySetupConfig {
  /** Commands of the `setup` queue run at once per project (1–16, default 2). */
  concurrency?: number;
  /** How long one `postCreate` command may run, in ms (10 000–1 800 000, default 120 000). */
  timeoutMs?: number;
  /** How many more times a failed `postCreate` command runs (0–3, default 1). */
  retries?: number;
  /** Limits of named queues (1–16); `checks` defaults to 2, any other to 1. */
  queues?: Record<string, number>;
}

/**
 * `.funny.json` `worktree` (openspec worktree-sparse-checkout). Read the
 * patterns with `sparseExcludePatterns` (`@funny/shared/funny-config-schema`).
 */
export interface FunnyWorktreeConfig {
  /**
   * Paths left out of every worktree funny creates (gitignore syntax, relative
   * to the repository root, e.g. ["assets/big/"]). They stay in the repository
   * and in every commit; only their files are not written to disk.
   */
  exclude?: string[];
}

/** A declared check that says how it takes a scope and a filter; `{}` is the value. */
export interface FunnyCheckCommand {
  command: string;
  /** Added after the command when the run has a scope, e.g. "-- {}". */
  scope?: string;
  /** Added after the command when the run has a test-name filter, e.g. "--filter {}". */
  filter?: string;
  /** False when the command limits itself or runs elsewhere: it takes no place in the `checks` queue. */
  queue?: boolean;
  /** Names of the project secrets the command gets in its environment; never values. */
  secrets?: string[];
}

/** A string takes neither a scope nor a filter. */
export type FunnyCheckEntry = string | FunnyCheckCommand;

/**
 * `.funny.json` `checks` (openspec declared-checks): the command of each kind
 * of check. Read it with `declaredChecks` (`@funny/shared/checks`).
 */
export type FunnyChecksConfig = Partial<Record<CheckKind, FunnyCheckEntry>>;

export interface FunnyProjectConfig {
  /** JSON Schema of the file, for editors (`funny.schema.json`). */
  $schema?: string;
  /** Relative paths to .env files to copy into worktrees (e.g. "packages/runtime/.env") */
  envFiles?: string[];
  /** Port groups — each group gets one unique port shared across its envVars */
  portGroups?: FunnyPortGroup[];
  /**
   * Shell commands to run in the worktree after creation (e.g. ["bun install"]).
   * A string uses the `setup` queue; an object names its queue. Read them with
   * `postCreateCommands` (`@funny/core/ports`).
   */
  postCreate?: FunnyPostCreateEntry[];
  /** How heavy commands (setup, checks) are queued and run on the runner. */
  setup?: FunnySetupConfig;
  /** What `funny_run_checks` runs per kind of check, instead of what it detects. */
  checks?: FunnyChecksConfig;
  /** Managed processes — auto-started with the project, optionally auto-restarted */
  processes?: FunnyProcessConfig[];
  /** Automations — synced to DB on project load */
  automations?: FunnyAutomationConfig[];
  /**
   * Extra gitignore patterns kept out of rewind checkpoints and undo snapshots,
   * on top of the built-in build and dependency folders (e.g. ["*.sqlite", "out/"]).
   * Rewind never deletes the files they match.
   */
  checkpointExclude?: string[];
  /** How new worktrees are checked out. */
  worktree?: FunnyWorktreeConfig;
}

/** Where an automation comes from: made in the UI, or defined by a file of the repository. */
export type AutomationSource = 'ui' | 'config' | 'repo';

/** Process health metrics emitted via WebSocket */
export interface WSCommandMetricsData {
  commandId: string;
  projectId: string;
  uptime: number;
  restartCount: number;
  memoryUsageKB: number;
}

// ─── Native Git Build (WebSocket events) ────────────────

export interface WSNativeGitBuildOutputData {
  text: string;
  channel: 'stdout' | 'stderr';
}

export interface WSNativeGitBuildStatusData {
  status: 'building' | 'completed' | 'failed';
  exitCode?: number;
}
