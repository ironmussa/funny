/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: AgentRunnerControl, CommandRunner, RuntimeServiceProvider
 *
 * The cleanup of the projects' repositories (`git gc --auto`). funny's own
 * fetches never start one (`NO_AUTO_MAINTENANCE`, core `git/process.ts`),
 * because it stalled the disk while agents worked; so the runner does it here,
 * one repository at a time, only while no agent and no command is at work in
 * the repository or its worktrees, and records each one. A command funny runs
 * is seen when it is a job or a startup command, or when core
 * `git/working-folders.ts` notes it.
 */
import { cleanUpRepository, gitCommonDir, type RepositoryCleanup } from '@funny/core/git';
import { workingFolders } from '@funny/core/git/working-folders';
import { runAsync, scheduleRepeating } from '@funny/shared/async';
import { type DomainError, errorMessage, internal } from '@funny/shared/errors';
import { ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';
import { recordHistogram } from '../lib/telemetry.js';
import { activeAgentCwds } from './agent-runner-control.js';
import { activeCommandCwds } from './command-runner.js';
import { isServerSessionActive } from './server-session.js';
import { getServices } from './service-registry.js';
import { shutdownManager, ShutdownPhase } from './shutdown-manager.js';

const NS = 'git-maintenance';

/** Short, so a repository that is seldom idle is found idle; a check of one under its threshold is cheap. */
const PASS_INTERVAL_MS = 15 * 60_000;

/**
 * How long a repository is left alone after a cleanup that failed, or that left
 * it over its threshold: another one would read and write as much for the same
 * end. Git waits as long after a detached gc that reported a problem.
 */
const REST_MS = 24 * 60 * 60_000;

export interface GitMaintenanceDeps {
  /** The projects' checkouts on this machine. */
  projectPaths: () => Promise<string[]>;
  /** Where the running jobs work: the server keeps them. */
  jobCwds: () => Promise<string[]>;
  /** Where this process has agents (running or starting) and commands at work, now. */
  localCwds: () => string[];
  cleanUp: typeof cleanUpRepository;
  now: () => number;
}

const defaultDeps: GitMaintenanceDeps = {
  projectPaths: async () => {
    const projects = await getServices().projects.listProjects('');
    return projects.flatMap((project) => {
      if (project.localPath) return project.localPath;
      // A project of someone else (`memberRole`) with no folder chosen here: its
      // path is on its owner's machine, and what is at that path here is not it.
      return 'memberRole' in project ? [] : project.path;
    });
  },
  jobCwds: async () => {
    const jobs = await getServices().jobs.listRunningJobs();
    // Only an agent's own task has no folder: its agent, still running, tells it.
    return jobs.flatMap((job) => job.cwd ?? []);
  },
  localCwds: () => [...activeAgentCwds(), ...activeCommandCwds(), ...workingFolders()],
  cleanUp: cleanUpRepository,
  now: Date.now,
};

export class GitMaintenance {
  private readonly deps: GitMaintenanceDeps;
  /** When a repository may be cleaned again (`REST_MS`), by git common directory. */
  private readonly restUntil = new Map<string, number>();
  private pass: ResultAsync<void, DomainError> | null = null;

  constructor(deps: Partial<GitMaintenanceDeps> = {}) {
    this.deps = { ...defaultDeps, ...deps };
  }

  /**
   * Cleans each idle repository of the projects that is over git's threshold,
   * one after another. A busy one waits for a later pass. Called during a pass,
   * it answers that pass. An `Err` is a pass that could not go on (the server
   * did not answer); a cleanup that fails is only recorded.
   */
  runPass(signal?: AbortSignal): ResultAsync<void, DomainError> {
    this.pass ??= ResultAsync.fromPromise(
      this.cleanRepositories(signal).finally(() => {
        this.pass = null;
      }),
      (error) => internal(errorMessage(error)),
    );
    return this.pass;
  }

  private async cleanRepositories(signal?: AbortSignal): Promise<void> {
    for (const [repository, cwd] of await this.repositories()) {
      if (signal?.aborted) return;
      if ((this.restUntil.get(repository) ?? 0) > this.deps.now()) continue;
      if (await this.isBusy(repository)) {
        log.debug('Repository in use, cleanup left for later', { namespace: NS, repository });
        continue;
      }
      await this.clean(repository, cwd, signal);
    }
  }

  /** One checkout per repository, by git common directory: worktrees share it. */
  private async repositories(): Promise<Map<string, string>> {
    const repositories = new Map<string, string>();
    for (const cwd of await this.deps.projectPaths()) {
      const repository = (await gitCommonDir(cwd)).unwrapOr(null);
      if (repository && !repositories.has(repository)) repositories.set(repository, cwd);
    }
    return repositories;
  }

  /**
   * Whether an agent or a command works in the repository, in any of its
   * worktrees or folders. A folder whose repository cannot be told counts as
   * this one. What this process runs is read last, with nothing awaited after
   * the read that decides.
   */
  private async isBusy(repository: string): Promise<boolean> {
    const repositoryOf = new Map<string, string | null>();
    const locate = async (cwds: string[]) => {
      for (const cwd of cwds) {
        repositoryOf.set(cwd, (await gitCommonDir(cwd)).unwrapOr(repository));
      }
    };
    const inRepository = (cwd: string) => repositoryOf.get(cwd) === repository;

    const jobs = await this.deps.jobCwds();
    await locate(jobs);
    if (jobs.some(inRepository)) return true;
    for (;;) {
      const local = this.deps.localCwds();
      const unknown = local.filter((cwd) => !repositoryOf.has(cwd));
      if (unknown.length === 0) return local.some(inRepository);
      await locate(unknown);
    }
  }

  private async clean(repository: string, cwd: string, signal?: AbortSignal): Promise<void> {
    const startedAt = this.deps.now();
    const result = await this.deps.cleanUp(cwd, { signal });
    const endedAt = this.deps.now();
    const durationMs = endedAt - startedAt;
    result.match(
      (cleanup) => this.recordSuccess(repository, durationMs, cleanup),
      (error) => {
        const fields = { repository, durationMs, result: 'failure', error: error.message };
        log.warn('Repository cleanup failed', { namespace: NS, ...fields });
        recordDuration(repository, durationMs, 'failure');
      },
    );
    // A cleanup the shutdown cut short says nothing of the repository.
    const rests = result.isErr() ? !signal?.aborted : result.value.stillOverThreshold;
    if (rests) this.restUntil.set(repository, endedAt + REST_MS);
  }

  /** Nothing to record when the repository was under its threshold. */
  private recordSuccess(repository: string, durationMs: number, cleanup: RepositoryCleanup): void {
    if (!cleanup.cleaned) return;
    log.info('Repository cleaned up', {
      namespace: NS,
      repository,
      durationMs,
      result: 'success',
      stillOverThreshold: cleanup.stillOverThreshold,
    });
    recordDuration(repository, durationMs, 'success');
  }
}

function recordDuration(
  repository: string,
  durationMs: number,
  result: 'success' | 'failure',
): void {
  recordHistogram('git.maintenance.duration_ms', durationMs, {
    unit: 'ms',
    attributes: { repository, result },
  });
}

/** How long the shutdown waits for a cleanup it cut short: git ends on the signal. */
const STOP_WAIT_MS = 3_000;

let stopSchedule: (() => Promise<void>) | null = null;

/**
 * Runs a pass every `intervalMs`, the first one after that long, until the
 * shutdown or the returned function, which also ends a cleanup at work.
 */
export function startGitMaintenance(
  maintenance: Pick<GitMaintenance, 'runPass'> = new GitMaintenance(),
  intervalMs = PASS_INTERVAL_MS,
): () => Promise<void> {
  if (stopSchedule) return stopSchedule;
  const shutdown = new AbortController();
  let pass: Promise<void> = Promise.resolve();
  const failed = (error: string) => {
    log.warn('Repository cleanup pass failed', { namespace: NS, error });
  };
  const schedule = scheduleRepeating(
    async () => {
      // The projects and the running jobs are the server's to say.
      if (!isServerSessionActive()) return;
      pass = maintenance.runPass(shutdown.signal).match(
        () => undefined,
        (error) => failed(error.message),
      );
      await pass;
    },
    intervalMs,
    { unref: true, onError: (error) => failed(errorMessage(error)) },
  );
  const stop = async () => {
    stopSchedule = null;
    schedule.stop();
    shutdown.abort();
    await runAsync(() => pass, { timeoutMs: STOP_WAIT_MS }).catch(() => undefined);
  };
  stopSchedule = stop;
  return stop;
}

shutdownManager.register('git-maintenance', () => stopSchedule?.(), ShutdownPhase.SERVER);
