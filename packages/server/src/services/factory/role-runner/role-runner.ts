/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * The role runner (openspec factory-role-runner): runs one read-only factory
 * role (triage, review, spec writer, sentinel) on a thread and answers its
 * validated result. It owns the role thread's lifecycle: adopt the thread a
 * run already started (by its title) or launch a new read-only one, wait for
 * it, read and validate its final message (asking once more when it is
 * invalid), free its checkout once the answer is acted on, and stop it when
 * nobody will read it. The role keeps its prompt, inputs, schema and what it
 * does with the answer.
 *
 * Three ways to run (D3):
 * - `run`: adopt or launch, wait, read, settle, free (triage, review: inside a step);
 * - `start` + `poll`: a thread read on a later tick (the sentinel);
 * - `start` + `read`: a thread read when its turn ends (the spec writer).
 */

import { errorMessage } from '@funny/shared/errors';
import { err, ok, type Result } from 'neverthrow';
import type { z } from 'zod';

import { log } from '../../../lib/logger.js';
import { roleThreadPrefix } from './role-identity.js';
import { roleLaunchBody, type RoleAgent, type RoleRequest } from './role-launch.js';
import {
  parseRoleResult,
  readRoleResult,
  roleResultPorts,
  type RoleResultError,
} from './role-results.js';
import type { RoleThreads } from './role-threads.js';

/** How a role's read of its thread goes. */
export interface RoleRead<Schema extends z.ZodType> {
  schema: Schema;
  /** Ask once more, on the same thread, when the result is missing or invalid. */
  reemit: boolean;
  /** The role, in errors: "the reviewer". */
  who: string;
}

/** What `run` ended with. */
export type RoleAnswer<T> =
  /** A valid answer, acted on by `settle` (whose value this is); its checkout was freed. */
  | { kind: 'settled'; threadId: string; value: T }
  /** The thread completed without a valid result, after the re-emit request when allowed. */
  | { kind: 'no-answer'; threadId: string; reason: string; asked: boolean }
  /** The thread ended without completing. */
  | { kind: 'ended'; threadId: string; status: string; reason?: string }
  /** No thread could be adopted or launched. */
  | { kind: 'not-started'; error: string }
  /** The role was stopped (its run was): its answer is not read. */
  | { kind: 'stopped'; threadId: string }
  /** The role's subject is no longer current (a review of an old head): its answer is not stored. */
  | { kind: 'discarded'; threadId: string };

/** Where a started thread is (`poll`). */
export type RolePoll<T> =
  | { kind: 'running' }
  | { kind: 'missing' }
  | { kind: 'ended'; status: string }
  | { kind: 'answer'; value: T }
  | { kind: 'no-answer'; reason: string };

/** The points of `run` at which a role may stop or drop its thread. */
export type RoleCheckpoint =
  /** A new thread was just launched. */
  | 'launched'
  /** The thread's turn ended. */
  | 'ended'
  /** Its result was read. */
  | 'read';

export interface RunRoleOptions<Schema extends z.ZodType, T> {
  read: RoleRead<Schema>;
  signal: AbortSignal;
  /** Adopt the newest thread of the subject started since `since`, unless it is `except`. */
  adopt?: {
    since: string;
    except?: string;
    /** An adopted thread that ended without an answer is followed by a new one, once. */
    relaunchWithoutAnswer?: boolean;
  };
  /** The request; called only when a thread must be launched. */
  request(): Promise<Result<RoleRequest, string>>;
  /** The thread the role runs on, adopted or launched, before it is noted. */
  started?(threadId: string): Promise<void>;
  /** Whether the role stops (or drops) its thread at `at`; null goes on. */
  checkpoint?(at: RoleCheckpoint): 'stopped' | 'discarded' | null;
  /** Stop the thread when the role stops. */
  abandonWhenStopped?: boolean;
  /** Act on the valid answer; the checkout is freed after it. */
  settle(value: z.output<Schema>, threadId: string): Promise<T>;
}

/**
 * The statuses that end a role thread's turn. A runner interruption is not one
 * (the runner resumes the thread): a polled role reads it as still running, and
 * its caller's own time limit bounds it.
 */
const TERMINAL = new Set(['completed', 'failed', 'stopped']);

/** Threads whose agent the runner is asking to emit its result again: those turns are its own. */
const askingAgain = new Set<string>();

export interface RoleRunner {
  run<Schema extends z.ZodType, T>(
    request: RoleRequest['subject'],
    options: RunRoleOptions<Schema, T>,
  ): Promise<RoleAnswer<T>>;
  start(request: RoleRequest, adoptSince?: string): Promise<Result<string, string>>;
  poll<Schema extends z.ZodType>(
    threadId: string,
    read: RoleRead<Schema>,
  ): Promise<RolePoll<z.output<Schema>>>;
  read<Schema extends z.ZodType>(
    threadId: string,
    read: RoleRead<Schema>,
    signal?: AbortSignal,
  ): Promise<Result<z.output<Schema>, RoleResultError>>;
  askingAgain(threadId: string): boolean;
  /** Send a message on a role thread (a member's request); an error when it cannot take one. */
  send(threadId: string, content: string): Promise<Result<void, string>>;
  release(threadId: string): Promise<void>;
  abandon(threadId: string): Promise<void>;
}

/** A role runner on `threads`; `runId` names the run in its logs. */
export function createRoleRunner(threads: RoleThreads, context: { runId?: string } = {}) {
  async function launch(request: RoleRequest): Promise<Result<string, string>> {
    const launched = await threads.launch(roleLaunchBody(request));
    if (launched.isErr()) return err(launched.error.message);
    return launched.value.threadId
      ? ok(launched.value.threadId)
      : err('the runner returned no thread');
  }

  async function read<Schema extends z.ZodType>(
    threadId: string,
    spec: RoleRead<Schema>,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Result<z.output<Schema>, RoleResultError>> {
    if (!spec.reemit) {
      const parsed = parseRoleResult(spec.schema, await threads.finalMessage(threadId));
      return parsed.mapErr((reason) => ({ reason, asked: false }));
    }
    const ports = roleResultPorts(
      {
        signal,
        finalMessage: threads.finalMessage,
        waitThread: threads.wait,
        followUp: threads.followUp,
      },
      threadId,
      spec.who,
    );
    return readRoleResult(spec.schema, {
      finalMessage: ports.finalMessage,
      askAgain: async (prompt) => {
        askingAgain.add(threadId);
        try {
          return await ports.askAgain(prompt);
        } finally {
          askingAgain.delete(threadId);
        }
      },
    });
  }

  async function release(threadId: string): Promise<void> {
    if (!threads.release) return;
    await threads.release(threadId).catch((cause: unknown) => {
      log.warn('Issue factory could not free a role thread worktree', {
        namespace: 'factory',
        runId: context.runId,
        threadId,
        error: errorMessage(cause),
      });
    });
  }

  const abandon = async (threadId: string) => {
    await threads.abandon?.(threadId);
  };

  /** The role's answer at checkpoint `at`, when it stops there (stopping its thread when asked). */
  async function stopAt<Schema extends z.ZodType, T>(
    threadId: string,
    options: RunRoleOptions<Schema, T>,
    at: RoleCheckpoint,
  ): Promise<RoleAnswer<T> | null> {
    const kind = options.checkpoint?.(at) ?? null;
    if (!kind) return null;
    // After the read the turn is over: there is nothing left to stop.
    if (kind === 'stopped' && at !== 'read' && options.abandonWhenStopped) await abandon(threadId);
    return { kind, threadId };
  }

  /** Read the answer of a completed thread and settle it; its checkout is freed after. */
  async function settleAnswer<Schema extends z.ZodType, T>(
    threadId: string,
    options: RunRoleOptions<Schema, T>,
  ): Promise<RoleAnswer<T>> {
    const result = await read(threadId, options.read, options.signal);
    const stopped = await stopAt(threadId, options, 'read');
    if (stopped) return stopped;
    if (result.isErr()) return { kind: 'no-answer', threadId, ...result.error };
    const value = await options.settle(result.value, threadId);
    // The answer is acted on: nothing reads this checkout again.
    await release(threadId);
    return { kind: 'settled', threadId, value };
  }

  /** Note `threadId`, wait for it, read its answer and settle it. */
  async function follow<Schema extends z.ZodType, T>(
    threadId: string,
    options: RunRoleOptions<Schema, T>,
    agent?: RoleAgent,
  ): Promise<RoleAnswer<T>> {
    await options.started?.(threadId);
    await threads.noted?.(threadId, agent);
    const end = await threads.wait(threadId, options.signal);
    const stopped = await stopAt(threadId, options, 'ended');
    if (stopped) return stopped;
    if (end.status !== 'completed') {
      return { kind: 'ended', threadId, status: end.status, reason: end.reason };
    }
    return settleAnswer(threadId, options);
  }

  /** The thread of the subject the run already started, when the role adopts one. */
  async function adoptable(
    subject: RoleRequest['subject'],
    adopt: RunRoleOptions<z.ZodType, unknown>['adopt'],
  ): Promise<string | null> {
    if (!adopt) return null;
    const found = await threads.find(roleThreadPrefix(subject), adopt.since);
    return found && found !== adopt.except ? found : null;
  }

  /** Whether an adopted thread's end calls for a new thread: it ended without an answer. */
  function relaunches<Schema extends z.ZodType, T>(
    end: RoleAnswer<T>,
    options: RunRoleOptions<Schema, T>,
  ): boolean {
    const unanswered = end.kind === 'ended' || end.kind === 'no-answer';
    return unanswered && !!options.adopt?.relaunchWithoutAnswer && !options.checkpoint?.('ended');
  }

  /** Launch a new thread for the role and follow it. */
  async function launchAndFollow<Schema extends z.ZodType, T>(
    options: RunRoleOptions<Schema, T>,
  ): Promise<RoleAnswer<T>> {
    const request = await options.request();
    if (request.isErr()) return { kind: 'not-started', error: request.error };
    const launched = await launch(request.value);
    if (launched.isErr()) return { kind: 'not-started', error: launched.error };
    // Stopped, or no longer current, while the launch was in flight.
    const stopped = await stopAt(launched.value, options, 'launched');
    return stopped ?? follow(launched.value, options, request.value.agent);
  }

  return {
    async run<Schema extends z.ZodType, T>(
      subject: RoleRequest['subject'],
      options: RunRoleOptions<Schema, T>,
    ): Promise<RoleAnswer<T>> {
      const adopted = await adoptable(subject, options.adopt);
      if (adopted) {
        const end = await follow(adopted, options);
        // It ended without an answer (stopped with an earlier attempt): run afresh.
        if (!relaunches(end, options)) return end;
      }
      return launchAndFollow(options);
    },

    async start(request: RoleRequest, adoptSince?: string): Promise<Result<string, string>> {
      if (adoptSince !== undefined) {
        const adopted = await threads.find(roleThreadPrefix(request.subject), adoptSince);
        if (adopted) return ok(adopted);
      }
      return launch(request);
    },

    async poll<Schema extends z.ZodType>(
      threadId: string,
      spec: RoleRead<Schema>,
    ): Promise<RolePoll<z.output<Schema>>> {
      // Without a status reader, no thread of these can be found.
      const status = (await threads.status?.(threadId)) ?? null;
      if (status === null) return { kind: 'missing' };
      if (!TERMINAL.has(status)) return { kind: 'running' };
      if (status !== 'completed') return { kind: 'ended', status };
      const result = await read(threadId, spec);
      return result.isOk()
        ? { kind: 'answer', value: result.value }
        : { kind: 'no-answer', reason: result.error.reason };
    },

    read,
    askingAgain: (threadId: string) => askingAgain.has(threadId),
    send: async (threadId: string, content: string) =>
      threads.followUp
        ? threads.followUp.send(threadId, content)
        : err('the role thread cannot take a follow-up'),
    release,
    abandon,
  } satisfies RoleRunner;
}
