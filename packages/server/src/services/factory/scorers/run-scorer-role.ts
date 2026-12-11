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

const scorerOutputSchema = z.object({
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
  signal: AbortSignal;
}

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
    `You are grading a completed pull request with the "${scorer.name}" rubric.`,
    'Read the rubric, issue text, diff, and review verdicts from your role inputs.',
    'Choose exactly one of these declared labels:',
    declared,
    'Respond with JSON: { "label": "<declared label>", "rationale": "<brief explanation>" }.',
  ].join('\n');
}

export async function runScorerRole(
  runner: Pick<RoleRunner, 'start' | 'read' | 'release'>,
  input: RunScorerRoleInput,
): Promise<ScorerRoleOutcome> {
  const request: RoleRequest = {
    subject: {
      role: 'scorer',
      scorerName: input.scorer.name,
      runId: input.runId,
      issueNumber: input.issueNumber,
    },
    scope: { projectId: input.projectId, mode: input.mode },
    prompt: buildScorerPrompt(input.scorer),
    agent: input.agent,
    roleInputs: {
      rubric: input.scorer.rubric,
      issue: input.issueText,
      diff: input.diff,
      verdicts: input.verdicts,
    },
  };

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
