/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * Keeps a copy of a sandbox thread's work in its GitHub repository
 * (`sandbox-backup-git.ts`), so losing the machine does not lose the work.
 * A copy is made at the end of each turn, every few minutes while the agent
 * is at work or waits for an answer, and when the server is about to put the
 * machine to sleep. Only a sandbox runner copies: any other runner's checkout
 * is on the user's own disk.
 *
 * The copy goes to the thread's own repository, the one its GitHub App token
 * is for, never to whatever `origin` the agent configured, and only while that
 * repository is private, unless the owner chose otherwise for the project:
 * anyone who can read a repository can fetch the copy, uncommitted files
 * included. The first failure
 * after a success (or ever) shows a card in the thread: work that is not
 * copied is something its owner has to know.
 */

import { cloneAuthEnv } from '@funny/core/git';
import { badRequest, forbidden, internal, notFound, type DomainError } from '@funny/shared/errors';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { githubApiFetch } from '../routes/github/helpers.js';
import {
  pushSandboxBackup,
  type BackupRemote,
  type PushedBackup,
  type RestoredBackup,
} from './sandbox-backup-git.js';
import { prepareSandboxGithub, type GithubAppToken } from './sandbox-github-auth.js';
import { allowsPublicBackup, isSandboxRunner } from './sandbox-runner.js';
import { emitWorkflowEvent } from './workflow-event-helpers.js';

const NAMESPACE = 'sandbox-backup';
/** Between copies while the agent works: what a lost machine can cost at most. */
const BACKUP_INTERVAL_MS = 5 * 60_000;

const repositoryVisibilitySchema = z.object({ private: z.boolean() });

export interface BackupTarget {
  threadId: string;
  userId: string;
  cwd: string;
}

export interface SandboxBackupDeps {
  isSandbox(): boolean;
  githubToken(threadId: string): Promise<Pick<GithubAppToken, 'token' | 'repo'> | null>;
  /** Whether only its collaborators can read the repository. Asked before each copy. */
  isPrivate(github: Pick<GithubAppToken, 'token' | 'repo'>): Promise<boolean>;
  /** The owner lets the work be copied to a public repository. */
  allowsPublic(): boolean;
  push(input: {
    threadId: string;
    cwd: string;
    remote: BackupRemote;
    previous?: string;
  }): ResultAsync<PushedBackup, DomainError>;
  /** Show the owner that the work could not be copied. */
  tellFailure(target: BackupTarget, message: string): Promise<void>;
  intervalMs?: number;
}

/** What the runner remembers of a thread between copies. */
interface BackupState {
  /** The last copy's fingerprint. */
  fingerprint?: string;
  /** The owner was told that copying fails, and it has not worked since. */
  told: boolean;
  /** The copy under way. */
  running?: Promise<void>;
  /** A copy that waits for the running one; later requests share it. */
  next?: ResultAsync<void, DomainError>;
  timer?: ReturnType<typeof setInterval>;
}

export function createSandboxBackups(deps: SandboxBackupDeps) {
  const states = new Map<string, BackupState>();
  const stateOf = (threadId: string): BackupState => {
    const existing = states.get(threadId);
    if (existing) return existing;
    const state: BackupState = { told: false };
    states.set(threadId, state);
    return state;
  };

  /** Refuses a repository anyone can read; one that cannot be checked counts as such. */
  function keptFromTheOpen(github: Pick<GithubAppToken, 'token' | 'repo'>) {
    if (deps.allowsPublic()) return okAsync<typeof github, DomainError>(github);
    return ResultAsync.fromPromise(deps.isPrivate(github), (error) =>
      internal(`Could not check that the GitHub repository is private: ${String(error)}`),
    ).andThen((isPrivate) =>
      isPrivate
        ? okAsync(github)
        : errAsync(
            forbidden(
              'The GitHub repository is public, so the work is not copied there. To copy it anyway, turn on "Copy work to a public repository" in the project settings; it applies to new sandboxes.',
            ),
          ),
    );
  }

  function copy(target: BackupTarget, state: BackupState): ResultAsync<void, DomainError> {
    const { threadId, cwd } = target;
    const startedAt = Date.now();
    return ResultAsync.fromPromise(deps.githubToken(threadId), (error) => internal(String(error)))
      .andThen((github) =>
        github
          ? okAsync(github)
          : errAsync(notFound('The sandbox has no access to the GitHub repository')),
      )
      .andThen(keptFromTheOpen)
      .andThen(({ token, repo }) => {
        const url = `https://github.com/${repo}.git`;
        return deps.push({
          threadId,
          cwd,
          remote: { url, env: cloneAuthEnv(url, token) },
          previous: state.fingerprint,
        });
      })
      .map(({ fingerprint, pushed }) => {
        state.fingerprint = fingerprint;
        state.told = false;
        metric('sandbox.backup', 1, {
          unit: '1',
          attributes: { outcome: pushed ? 'copied' : 'unchanged' },
        });
        if (pushed) {
          metric('sandbox.backup_ms', Date.now() - startedAt, { type: 'gauge', unit: 'ms' });
        }
      })
      .orElse((error) => {
        metric('sandbox.backup', 1, { unit: '1', attributes: { outcome: 'failed' } });
        log.warn('Could not copy the sandbox work to GitHub', {
          namespace: NAMESPACE,
          threadId,
          error: error.message,
        });
        if (state.told) return errAsync(error);
        state.told = true;
        return ResultAsync.fromSafePromise(deps.tellFailure(target, error.message)).andThen(() =>
          errAsync(error),
        );
      });
  }

  /**
   * Copy the thread's work now. One copy of a thread runs at a time; a request
   * made meanwhile gets one that starts after it, so it holds the latest work.
   */
  function backup(target: BackupTarget): ResultAsync<void, DomainError> {
    if (!deps.isSandbox()) return errAsync(badRequest('Only a sandbox copies its work'));
    const state = stateOf(target.threadId);
    if (state.next) return state.next;
    const begin = () => {
      const current = copy(target, state);
      const ended: Promise<void> = Promise.resolve(current).then(() => {
        if (state.running === ended) state.running = undefined;
      });
      state.running = ended;
      return current;
    };
    if (!state.running) return begin();
    const next = new ResultAsync(
      state.running.then(() => {
        state.next = undefined;
        return begin();
      }),
    );
    state.next = next;
    return next;
  }

  const stopTimer = (threadId: string) => {
    const state = states.get(threadId);
    clearInterval(state?.timer);
    if (state) state.timer = undefined;
  };

  return {
    backup,

    /** The agent started: copy its work at intervals until its run ends. */
    watch(target: BackupTarget): void {
      if (!deps.isSandbox()) return;
      stopTimer(target.threadId);
      const timer = setInterval(() => void backup(target), deps.intervalMs ?? BACKUP_INTERVAL_MS);
      timer.unref?.();
      stateOf(target.threadId).timer = timer;
    },

    /** The run ended: no more copies at intervals. */
    unwatch: stopTimer,
  };
}

/** The production copies of this runner. */
export const sandboxBackups = createSandboxBackups({
  isSandbox: isSandboxRunner,
  githubToken: prepareSandboxGithub,
  isPrivate: async ({ token, repo }) => {
    const answer = await githubApiFetch(`/repos/${repo}`, token, undefined, {
      freshMs: 0,
      serveStale: false,
    });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status}`);
    return repositoryVisibilitySchema.parse(await answer.json()).private;
  },
  allowsPublic: allowsPublicBackup,
  push: pushSandboxBackup,
  tellFailure: async ({ threadId, userId }, message) => {
    await postSandboxEvent(userId, threadId, 'sandbox:error', {
      phase: 'backup',
      message,
      hint: 'Commit and push your work: until this is solved it exists only in the sandbox.',
    });
  },
});

/** Tell the owner what a new sandbox brought back of the lost one's work. */
export async function announceRestoredWork(
  userId: string,
  threadId: string,
  restored: RestoredBackup,
): Promise<void> {
  await postSandboxEvent(
    userId,
    threadId,
    'sandbox:recovered',
    restored.found ? { found: true, savedAt: restored.savedAt } : { found: false },
  );
}

/** A card in the thread. Never fails: the work it reports on is already done. */
async function postSandboxEvent(
  userId: string,
  threadId: string,
  type: 'sandbox:error' | 'sandbox:recovered',
  data: Record<string, string | boolean>,
): Promise<void> {
  try {
    await emitWorkflowEvent(userId, threadId, type, data);
  } catch (error) {
    log.warn('Could not show a sandbox card in the thread', {
      namespace: NAMESPACE,
      threadId,
      type,
      error: String(error),
    });
  }
}
