/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What a run stopped by its regression proof says: the error of a commit that
 * is not proved again because the agent did not change it (#772), and what the
 * member can do next. Pure texts.
 */

import { CI_BLOCKED_REASON } from '@funny/shared/ci-blocked-cause';
import type { RegressionProofOpts } from '@funny/workflows/compiler';

/** How much of the agent's last message a run's reason keeps. */
const EXPLANATION_LIMIT = 800;

/**
 * The phrases of the factory's own errors that something matches anywhere in a
 * text: the flows' `should_retry`, and the reader of a blocked CI verdict. An
 * agent's words must not pass for one of them.
 */
const MATCHED_PHRASES = [
  { pattern: /Regression proof failed/gi, plain: 'the proof failed' },
  { pattern: new RegExp(CI_BLOCKED_REASON, 'gi'), plain: 'checks that need a person' },
];

/** The agent's last message as one short line; empty when it said nothing. */
function explanationOf(message: string | undefined): string {
  // Joined and cut first: neither may put a matched phrase together afterwards.
  const line = (message ?? '').replace(/\s+/g, ' ').trim();
  const cut =
    line.length > EXPLANATION_LIMIT ? `${line.slice(0, EXPLANATION_LIMIT).trimEnd()}…` : line;
  return MATCHED_PHRASES.reduce((text, { pattern, plain }) => text.replace(pattern, plain), cut);
}

const sentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/**
 * The error of a step that does not prove `sha` again: its proof failed with
 * `verdict` and the agent's turn after it left the pull request at that commit.
 * It never says "Regression proof failed", which would start another turn.
 */
export function proofNotRepeated(
  sha: string,
  verdict: string,
  lastMessage: string | undefined,
): string {
  const said = explanationOf(lastMessage);
  return [
    `Regression proof not run again: the agent changed nothing in the pull request after it failed, so its head is still ${sha.slice(0, 7)}.`,
    `The verdict: ${sentence(verdict)}`,
    ...(said ? [`The agent said: ${sentence(said)}`] : []),
  ].join(' ');
}

/** A stored reason of the proof, as it is or behind the step that stored it (`<step>[<id>] failed: `). */
const PROOF_REASON =
  /^(?:[a-z_]+\[[^\]]*\] failed: )?Regression proof (failed|unavailable|not run again)\b/;

/** Whether a run's stored reason is its regression proof: failed, not run again, or not possible to run. */
export const isProofReason = (reason: string): boolean => PROOF_REASON.test(reason);

const named = (words: readonly string[]) => words.map((word) => `\`${word}\``).join(' or ');

/** What a member can do about a proof the run stopped at, in the terms of its flow. */
function memberChoices(flow: Pick<RegressionProofOpts, 'exemptLabels' | 'changeKinds'>): string {
  const labels = flow.exemptLabels ?? [];
  const kinds = flow.changeKinds ?? [];
  const choices = [
    'fix the test and push it to the pull request',
    ...(labels.length > 0
      ? [
          `add the label ${named(labels)} to the issue, when it needs no regression test and the pull request changes none`,
        ]
      : []),
    `correct the run's kind of change, which the flow must allow in \`change_kinds\` (it allows ${
      kinds.length > 0 ? named(kinds) : 'none'
    })`,
  ];
  return `What you can do: ${choices.join('; ')}. Then retry the run (a corrected kind of change retries it by itself).`;
}

/**
 * The error a run is parked with, with what the member can do when its
 * regression proof failed. Added when the run stops and not by the step, whose
 * error the fixing agent reads: an exempt label is not its to choose.
 */
export function withProofChoices(
  error: string | undefined,
  /** The agent had a turn to fix it. */
  agentTried: boolean,
  flow: Pick<RegressionProofOpts, 'exemptLabels' | 'changeKinds'> | undefined,
): string | undefined {
  const outcome = error ? PROOF_REASON.exec(error)?.[1] : undefined;
  if (!error || !flow || !outcome || outcome === 'unavailable') return error;
  // A proof not run again already says that the agent had its turn.
  const tried = outcome === 'failed' && agentTried ? ['The agent already tried to fix it.'] : [];
  return [sentence(error), ...tried, memberChoices(flow)].join(' ');
}
