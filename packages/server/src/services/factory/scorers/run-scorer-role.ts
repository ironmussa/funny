/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: application-service
 * @domain layer: application
 *
 * Runs a single post-merge scorer as a read-only role through `role-runner`
 * (openspec factory-definition-and-measurement, task 5.4). Passes the rubric,
 * issue text, diff and review verdicts as `roleInputs`, accepts only a label
 * declared in the scorer file, and never alters the merged run.
 */

import type { FactoryScorerDefinition } from '@funny/shared/contracts/factory-scorers';
import { z } from 'zod';

import type { RoleAgent, RoleRequest, RoleRunner } from '../role-runner/index.js';
import { gradeScorerAnswer } from './parse-scorer.js';

export const scorerOutputSchema = z.object({
  label: z.string().trim().min(1),
  rationale: z.string().trim().min(1).max(4_000),
});

export interface RunScorerRoleInput {
  scorer: FactoryScorerDefinition;
  runId: string;
  issueNumber: number | null;
  projectId: string;
  mode: RoleRequest['scope']['mode'];
  agent: RoleAgent;
  issueText: string;
  diff: string;
  verdicts: string;
  /**
   * The run outcome graded and its failure reason (openspec
   * factory-outcomes-over-time, D8); a merged run when absent.
   */
  outcome?: string;
  signal: AbortSignal;
}

/** What a run without a pull request gives the scorer as its diff. */
export const NO_PULL_REQUEST_DIFF = '(no pull request)';

export type ScorerRoleOutcome =
  | {
      kind: 'scored';
      threadId: string;
      label: string;
      score: number;
      passed: boolean;
      rationale: string;
    }
  | {
      kind: 'failed';
      threadId: string | null;
      reason: string;
    };

function buildScorerPrompt(scorer: FactoryScorerDefinition): string {
  const declared = scorer.labels.map((l) => `- "${l.value}" (score ${l.score})`).join('\n');
  return [
    `You are grading a finished issue factory run with the "${scorer.name}" rubric.`,
    'Read your role inputs with `cat "$FUNNY_ROLE_INPUTS/<name>"`: the rubric (`rubric.md`), the run outcome (`outcome.md`), the issue text (`issue.md`), the diff (`diff.md`) and the review verdicts (`verdicts.md`). You have no network.',
    `A diff of "${NO_PULL_REQUEST_DIFF}" means the run opened none: grade what it did without one.`,
    'Choose exactly one of these declared labels:',
    declared,
    // The answer is read from a fenced json block (`parseRoleResult`), and a
    // polled role cannot be asked again: an unfenced answer was a lost score.
    'End your final message with exactly one fenced json block, and nothing after it:',
    '```json',
    '{ "label": "<declared label>", "rationale": "<brief explanation>" }',
    '```',
  ].join('\n');
}

/** The scoring thread's request: a read-only role with the run's inputs, never its text inline. */
export function scorerRoleRequest(input: Omit<RunScorerRoleInput, 'signal'>): RoleRequest {
  return {
    subject: {
      role: 'scorer',
      scorerName: input.scorer.name,
      runId: input.runId,
      issueNumber: input.issueNumber,
    },
    scope: { projectId: input.projectId, mode: input.mode },
    prompt: buildScorerPrompt(input.scorer),
    agent: input.agent,
    // File names the runner accepts (`@funny/shared/role-inputs`): a bare
    // `rubric` was refused, and no scoring thread ever started.
    roleInputs: {
      'rubric.md': input.scorer.rubric,
      'issue.md': input.issueText,
      'diff.md': input.diff,
      'verdicts.md': input.verdicts,
      'outcome.md': input.outcome ?? 'merged',
    },
  };
}

export async function runScorerRole(
  runner: Pick<RoleRunner, 'start' | 'read' | 'release'>,
  input: RunScorerRoleInput,
): Promise<ScorerRoleOutcome> {
  const request = scorerRoleRequest(input);
  const started = await runner.start(request);
  if (started.isErr()) {
    return { kind: 'failed', threadId: null, reason: started.error };
  }
  const threadId = started.value;
  try {
    const read = await runner.read(
      threadId,
      {
        schema: scorerOutputSchema,
        reemit: true,
        who: `scorer "${input.scorer.name}"`,
      },
      input.signal,
    );
    if (read.isErr()) {
      return { kind: 'failed', threadId, reason: read.error.reason };
    }
    const graded = gradeScorerAnswer(input.scorer, read.value);
    if (!graded.ok) {
      return { kind: 'failed', threadId, reason: graded.reason };
    }
    return {
      kind: 'scored',
      threadId,
      label: graded.label,
      score: graded.score,
      passed: graded.passed,
      rationale: graded.rationale,
    };
  } finally {
    await runner.release(threadId);
  }
}
