/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: contract
 * @domain layer: shared
 *
 * Scorers (openspec factory-definition-and-measurement, D5): rubric files
 * under `.funny/scorers/<slug>/scorer.md` graded by a read-only role after a
 * run merges. A score never gates admission, review or merge.
 */

import { z } from 'zod';

import { factoryAgentChoiceSchema } from './factory-stage-agents.js';

export const DEFAULT_DAILY_SCORER_CAP = 20;

/**
 * The run outcomes a scorer may grade (openspec factory-outcomes-over-time,
 * D8). `done` is not one: it has no change and no failure to grade.
 */
export const FACTORY_SCORED_OUTCOMES = ['merged', 'failed', 'stopped', 'no_change'] as const;
export type FactoryScoredOutcome = (typeof FACTORY_SCORED_OUTCOMES)[number];

export const factoryScorerLabelSchema = z
  .object({
    value: z.string().trim().min(1).max(64),
    score: z.number().finite(),
  })
  .strict();

export type FactoryScorerLabel = z.infer<typeof factoryScorerLabelSchema>;

export const factoryScorerFrontmatterSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    target: z.union([z.literal('run'), z.array(z.string().trim().min(1).max(64)).min(1)]),
    labels: z.array(factoryScorerLabelSchema).min(2),
    passing_score: z.number().finite(),
    sampling_rate: z.number().int().min(0).max(100),
    agent: factoryAgentChoiceSchema.optional(),
    /** The run outcomes it grades; merged runs only when absent. */
    outcomes: z.array(z.enum(FACTORY_SCORED_OUTCOMES)).min(1).default(['merged']),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    let hasPassing = false;
    let hasFailing = false;
    for (const [index, item] of data.labels.entries()) {
      if (seen.has(item.value)) {
        ctx.addIssue({
          code: 'custom',
          path: ['labels', index, 'value'],
          message: `Duplicate label "${item.value}"`,
        });
      }
      seen.add(item.value);
      if (item.score >= data.passing_score) hasPassing = true;
      else hasFailing = true;
    }
    if (!hasPassing) {
      ctx.addIssue({
        code: 'custom',
        path: ['labels'],
        message: 'At least one label must have score >= passing_score',
      });
    }
    if (!hasFailing) {
      ctx.addIssue({
        code: 'custom',
        path: ['labels'],
        message: 'At least one label must have score < passing_score so the rubric can fail',
      });
    }
  });

export type FactoryScorerFrontmatter = z.infer<typeof factoryScorerFrontmatterSchema>;

export interface FactoryScorerDefinition extends FactoryScorerFrontmatter {
  slug: string;
  rubric: string;
}

export const FACTORY_SCORE_STATES = ['claimed', 'scored', 'failed', 'not_sampled'] as const;

export type FactoryScoreState = (typeof FACTORY_SCORE_STATES)[number];

export interface FactoryScoreRecord {
  id: string;
  runId: string;
  factoryId: string;
  scorerName: string;
  scorerCommit: string | null;
  state: FactoryScoreState;
  label: string | null;
  score: number | null;
  passed: boolean | null;
  rationale: string | null;
  threadId: string | null;
  /** The run outcome it graded (`merged` on scores from before outcomes were recorded). */
  gradedState: FactoryScoredOutcome;
  createdAt: string;
  scoredAt: string | null;
}

export interface FactoryScorerSummary {
  scorerName: string;
  /** Merged runs scored, and those that passed. */
  scored: number;
  passed: number;
  passRate: number | null;
  /**
   * Runs that ended without merging, scored apart (openspec
   * factory-outcomes-over-time): never added into the merged share. Absent
   * when the scorer graded none.
   */
  notMerged?: { scored: number; passed: number; passRate: number | null };
}
