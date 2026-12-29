/**
 * Ports for thread creation and forking: the effects the use cases need, and
 * nothing more.
 *
 * Ownership:
 *  - ProjectAccessPort: whether the actor may start work in the target project
 *    (`steer`, the server's project access decision).
 *  - RunnerResolutionPort: the requesting user's runner selection for a new
 *    thread (runner-manager / runner-resolver). It must never return another
 *    user's runner.
 *  - SourceRunnerResolutionPort: the same selection for a fork, keyed by the
 *    source thread's project. Actor-scoped, no cross-user fallback.
 *  - RemoteThreadCreationPort / RemoteThreadForkPort: the signed identity
 *    forwarding plus the runner request transport (`RunnerRequestPort`).
 *    Headers, secrets, paths, JSON, and the per-variant error format live here.
 *  - ThreadRegistryPort: the central DB thread registry (`thread-registry`).
 *  - ThreadRoutingCachePort: the in-memory thread→runner routing cache (`runner-resolver`).
 *
 * Adapters may throw. The use cases map those throws to the same results the
 * legacy handlers produced (see create-thread.ts and fork-thread.ts).
 */

import type { Named } from '@gdp-ts/core';

import type { CreationPayload, CreationTarget } from '../domain/creation-target.js';
import type { ActorContext, OwnershipForkSource } from '../domain/fork-input.js';
import type { RunnerId, ThreadId, UserId } from '../domain/ids.js';
import type { ThreadOwnedBy } from '../domain/proofs/thread-owned-by.js';

/** `normal` → POST /api/threads on the runner. `idle` → POST /api/threads/idle. */
export type CreationIntent = 'normal' | 'idle';

export type { ActorContext } from '../domain/fork-input.js';

export interface CreateThreadCommand {
  readonly actor: ActorContext;
  readonly intent: CreationIntent;
  /** Legacy permissive creation envelope (already parsed as a JSON object). */
  readonly payload: CreationPayload;
}

/** Why no runner of the actor could serve the target (mirrors the resolver's reasons). */
export type RunnerUnavailableReason =
  | 'project-runner-offline'
  | 'general-runner-offline'
  | 'runner-not-chosen'
  | 'thread-sandbox-unavailable';

export type RunnerResolution =
  | {
      readonly ok: true;
      readonly runnerId: RunnerId;
      /**
       * Runner policy version read before the runner was selected and certified.
       * The route may be cached for that version only.
       */
      readonly policyVersion: number;
    }
  | { readonly ok: false; readonly reason: RunnerUnavailableReason };

export interface RunnerResolutionPort {
  /** Resolve (and certify) the actor's own runner for the target. */
  resolve(
    actor: ActorContext,
    target: CreationTarget,
    intent: CreationIntent,
  ): Promise<RunnerResolution>;
}

/** A JSON value as the runner sent it: the reply body of a thread creation or fork. */
export type RunnerJson =
  | string
  | number
  | boolean
  | null
  | RunnerJson[]
  | { [key: string]: RunnerJson };

export type RemoteCreationResponse =
  /** `thread` is the runner's parsed JSON response, returned to the client verbatim. */
  | { readonly ok: true; readonly thread: RunnerJson }
  | { readonly ok: false; readonly status: number; readonly message: string };

export interface RemoteThreadCreationPort {
  create(
    runnerId: RunnerId,
    actor: ActorContext,
    intent: CreationIntent,
    payload: CreationPayload,
  ): Promise<RemoteCreationResponse>;
}

export interface ThreadRegistration {
  readonly id: ThreadId;
  readonly projectId: string | null;
  readonly runnerId: RunnerId;
  readonly userId: UserId;
  readonly title?: string;
  readonly model?: string;
  readonly mode?: string;
  readonly branch?: string;
  readonly isScratch: boolean;
}

export interface ThreadRegistryPort {
  register(entry: ThreadRegistration): Promise<void>;
}

export interface ThreadRoutingCachePort {
  /**
   * Cache the thread's route. `policyVersion` is the one its runner was resolved
   * under (`RunnerResolution`): a route from an older policy is never served.
   */
  remember(threadId: ThreadId, userId: UserId, runnerId: RunnerId, policyVersion: number): void;
}

/** Why the actor may not start work in a project (null: they may). */
export type ProjectRefusal = { readonly status: 403 | 404; readonly message: string };

export interface ProjectAccessPort {
  /** Decide on the actor's current role on the project; 404 without one. */
  refusalToStart(actor: ActorContext, projectId: string): Promise<ProjectRefusal | null>;
}

export interface CreateThreadPorts {
  readonly projects: ProjectAccessPort;
  readonly runners: RunnerResolutionPort;
  readonly remote: RemoteThreadCreationPort;
  readonly registry: ThreadRegistryPort;
  readonly routingCache: ThreadRoutingCachePort;
}

// ── Fork ─────────────────────────────────────────────────────────

/** `fork` → POST /:id/fork on the runner. `fork-and-rewind` → POST /:id/fork-and-rewind. */
export type ForkVariant = 'fork' | 'fork-and-rewind';

export interface ForkThreadCommand<U, T> {
  readonly actor: Named<U, ActorContext>;
  readonly variant: ForkVariant;
  readonly source: Named<T, OwnershipForkSource>;
  readonly ownership: ThreadOwnedBy<U, T>;
  /** Raw request text, forwarded to the runner byte-for-byte. Never parsed here. */
  readonly body: string;
}

export interface SourceRunnerResolutionPort {
  /** Resolve (and certify) the actor's own runner for the source's project. */
  resolve(actor: ActorContext, projectId: string | null): Promise<RunnerResolution>;
}

export interface RemoteThreadForkPort {
  /**
   * Returns the parsed runner body on success. The error message is already
   * variant-formatted. `projectId` is the source's project (null for a scratch
   * source); the adapter certifies the runner for it before sending.
   */
  fork(
    runnerId: RunnerId,
    actor: ActorContext,
    variant: ForkVariant,
    sourceId: ThreadId,
    body: string,
    projectId: string | null,
  ): Promise<RemoteCreationResponse>;
}

export interface ForkThreadPorts {
  readonly runners: SourceRunnerResolutionPort;
  readonly remote: RemoteThreadForkPort;
  readonly registry: ThreadRegistryPort;
  readonly routingCache: ThreadRoutingCachePort;
}
