/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 *
 * The watcher's scoring of live runs (openspec factory-outcomes-over-time,
 * D7): builds the `scorers` module's sweep from the watcher's host, its role
 * threads and the factory's stored runs. The repository's scorer files are
 * read from the default branch at most every 10 minutes per factory. A score
 * never changes a run, and no gate reads one.
 */

import { FACTORY_RUN_ENDED_STATES } from '@funny/shared/contracts/factory-run-vocabulary';
import { errorMessage } from '@funny/shared/errors';
import { and, eq, gte, inArray } from 'drizzle-orm';

import { db } from '../../../db/index.js';
import { factoryRuns } from '../../../db/schema.js';
import { log } from '../../../lib/logger.js';
import { metric } from '../../../lib/telemetry.js';
import { issueInputs } from '../host/index.js';
import { createRoleRunner } from '../role-runner/index.js';
import { toView, type FactoryRunView } from '../runs/index.js';
import {
  createFactoryScoresRepository,
  loadRepoScorers,
  NO_PULL_REQUEST_DIFF,
  SCORE_HORIZON_MS,
  sweepScores,
  type SweepRun,
  type SweepScorer,
} from '../scorers/index.js';
import type { WatchedFactory } from '../settings/index.js';
import { scorerRoleThreads } from './factory-role-threads.js';
import type { TickReads } from './factory-watcher-reads.js';
import {
  stageAgentOf,
  type FactoryWatcherContext,
  type LaunchMode,
} from './factory-watcher-state.js';

const SCORERS_DIR = '.funny/scorers';
const SCORER_CACHE_MS = 10 * 60 * 1000;

/** Per factory: the scorers last read from its repository, and when. */
const scorerCache = new Map<string, { at: number; scorers: SweepScorer[] }>();

/** The repository's valid scorers, read from its default branch (cached for 10 minutes). */
async function repoScorers(
  w: FactoryWatcherContext,
  factoryId: string,
  reads: TickReads,
): Promise<SweepScorer[]> {
  const cached = scorerCache.get(factoryId);
  if (cached && Date.now() - cached.at < SCORER_CACHE_MS) return cached.scorers;
  const host = w.deps.github;
  const { reader } = reads;
  const head = await reads.defaultBranchHead();
  const commit = head.isOk() ? head.value.sha : null;
  const loaded = await loadRepoScorers({
    readScorerFiles: async () => {
      const slugs = (await host.listDefaultBranchDir(reader, SCORERS_DIR, 'dir')).unwrapOr([]);
      const files = await Promise.all(
        slugs.map(async (slug) => {
          const path = `${SCORERS_DIR}/${slug}/scorer.md`;
          const content = (await host.readDefaultBranchFile(reader, path)).unwrapOr(null);
          return content === null ? [] : [{ path, content, commit }];
        }),
      );
      return files.flat();
    },
  });
  for (const invalid of loaded.invalid) {
    log.warn('Issue factory scorer file is invalid', {
      namespace: 'factory',
      factoryId,
      path: invalid.path,
      errors: invalid.errors.join('; '),
    });
  }
  const scorers = loaded.valid.map(({ scorer, commit: at }) => ({ scorer, commit: at }));
  scorerCache.set(factoryId, { at: Date.now(), scorers });
  return scorers;
}

/** What the scoring role reads as the change: how to read it with git, or that there is none. */
function diffOf(run: FactoryRunView): string {
  if (!run.prUrl) return NO_PULL_REQUEST_DIFF;
  if (run.mergeSha) {
    return `Pull request ${run.prUrl}, merged as commit ${run.mergeSha}. Read the change with \`git show ${run.mergeSha}\` (the repository is fetched; you have no network).`;
  }
  return `Pull request ${run.prUrl}, not merged. Its branch may be gone; read what it changed with \`git log --all --oneline -20\` and \`git show <sha>\` if its commits are fetched.`;
}

function sweepRunOf(run: FactoryRunView): SweepRun {
  return {
    id: run.id,
    state: run.state,
    completedAt: run.completedAt,
    steps: [...new Set([...run.flowSteps, ...run.stepOptions.map((step) => step.stepId)])],
    issueNumber: run.issueNumber,
    failureReason: run.failureReason,
    diff: diffOf(run),
    verdicts: JSON.stringify(
      run.reviews.map((review) => ({
        sha: review.sha,
        verdict: review.verdict,
        findings: review.findings.map((finding) => `${finding.severity}: ${finding.title}`),
      })),
    ),
  };
}

/** The factory's runs that ended inside the scoring horizon. */
async function endedRuns(factoryId: string): Promise<SweepRun[]> {
  const rows = await db
    .select()
    .from(factoryRuns)
    .where(
      and(
        eq(factoryRuns.factoryId, factoryId),
        inArray(factoryRuns.state, [...FACTORY_RUN_ENDED_STATES]),
        gte(factoryRuns.completedAt, new Date(Date.now() - SCORE_HORIZON_MS).toISOString()),
      ),
    );
  return rows.map((row) => sweepRunOf(toView(row)));
}

/** One factory's scoring for this tick. Never throws. */
export async function sweepScoresOf(
  w: FactoryWatcherContext,
  factory: WatchedFactory,
  reads: TickReads,
  mode: LaunchMode,
  paused: boolean,
): Promise<void> {
  const { reader } = reads;
  try {
    const step = await sweepScores({
      factoryId: factory.id,
      projectId: factory.projectId,
      mode,
      scores: createFactoryScoresRepository(),
      roles: createRoleRunner(scorerRoleThreads(w.deps, factory)),
      scorers: () => repoScorers(w, factory.id, reads),
      endedRuns: () => endedRuns(factory.id),
      agent: () => stageAgentOf(w.deps, factory, 'scorer'),
      issueText: async (issueNumber) => {
        const text = await w.deps.github.issueText(reader, issueNumber);
        const inputs = issueInputs(issueNumber, text.isOk() ? text.value : null).roleInputs;
        return Object.values(inputs ?? {})[0] ?? '';
      },
      paused,
    });
    if (step === 'scored' || step === 'failed' || step === 'started') {
      metric('factory.scorer_sweep', 1, { unit: '1', attributes: { step } });
      log.info('Issue factory scoring', { namespace: 'factory', factoryId: factory.id, step });
    }
  } catch (cause) {
    log.warn('Issue factory scoring sweep failed', {
      namespace: 'factory',
      factoryId: factory.id,
      error: errorMessage(cause),
    });
  }
}
