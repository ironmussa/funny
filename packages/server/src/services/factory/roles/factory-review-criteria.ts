/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The acceptance criteria a review answers (openspec
 * factory-acceptance-evidence): the ones of the run's contract (`C1`, `C2`,
 * …) and always `C0`, the problem the issue itself reports, so a contract
 * built on a wrong diagnosis cannot pass on its own terms. The server numbers
 * them and matches the answers by id: a model may reword a text, not an id.
 *
 * An unmet criterion is a `high` finding the implementer gets. An unverified
 * one is not sent to it: the agent usually cannot produce what is missing.
 */

import {
  type FactoryContract,
  type FactoryCriterionAnswer,
  type FactoryCriterionEvidence,
  type FactoryReviewFinding,
  type FactoryReviewResult,
} from '@funny/shared/contracts/factory';

/** The criterion every review of an issue answers. */
const ISSUE_CRITERION_ID = 'C0';

const ISSUE_CRITERION =
  'The change solves the problem the issue reports, at its cause and not only its symptom.';

export interface ReviewCriterion {
  id: string;
  text: string;
}

/** The id of the contract's criterion at `index`. */
export const contractCriterionId = (index: number): string => `C${index + 1}`;

/** What a review of the whole pull request must answer, `C0` first. */
export function reviewCriteria(contract: FactoryContract | null): ReviewCriterion[] {
  return [
    { id: ISSUE_CRITERION_ID, text: ISSUE_CRITERION },
    ...(contract?.acceptanceCriteria ?? []).map((text, index) => ({
      id: contractCriterionId(index),
      text,
    })),
  ];
}

const ANSWER_FORMAT =
  '{ "id", "status": "met" | "not_met" | "unverified", "evidence", "note" }, where `met` needs `evidence` and the other two need `note`';

const EVIDENCE_FORMAT = [
  '  - a test: `{ "kind": "test", "path": "<file>", "name": "<test name>" }`',
  '  - a place in the code: `{ "kind": "code", "path": "<file>", "line": 42 }`',
  '  - a CI check of the commit: `{ "kind": "check", "name": "<check name>" }`',
];

/** Whether a result answers every criterion exactly once. */
export function answersEveryCriterion(
  expected: readonly ReviewCriterion[],
  answers: readonly FactoryCriterionAnswer[] | undefined,
): boolean {
  return expected.every(({ id }) => (answers ?? []).filter((a) => a.id === id).length === 1);
}

/**
 * Whether a result calls the issue's problem unsolved without the issue. Its
 * `fail` may rest on that alone, so the reviewer answers again: storing it as
 * `unverified` would keep a `fail` with nothing to fix.
 */
export function failsUnreadIssue(
  answers: readonly FactoryCriterionAnswer[] | undefined,
  issueRead: boolean,
): boolean {
  return (
    !issueRead && (answers ?? []).some((a) => a.id === ISSUE_CRITERION_ID && a.status === 'not_met')
  );
}

/** What the reviewer is told then. */
export const UNREAD_ISSUE_PROBLEM = `must answer ${ISSUE_CRITERION_ID} \`unverified\`, since the issue could not be read; give the verdict from the other criteria and your findings`;

/** What the reviewer is told when it left a criterion out. */
export function criteriaProblem(expected: readonly ReviewCriterion[]): string {
  const list = expected.map(({ id, text }) => `${id}: ${text}`).join(' / ');
  return `must answer each criterion exactly once, as ${ANSWER_FORMAT}: ${list}`;
}

/** How the reviewer answers the criteria, for a review of the whole pull request. */
export function criteriaSection(
  contract: FactoryContract | null,
  input: { issueRead: boolean; hasSpec: boolean },
): string[] {
  const last = contract ? contractCriterionId(contract.acceptanceCriteria.length - 1) : null;
  const others = last === null ? '' : ` and the contract's (C1 to ${last}, above)`;
  return [
    `Answer every criterion in \`criteria\`, once each, by its id: the issue's own problem${others}.`,
    `- ${ISSUE_CRITERION_ID}: ${ISSUE_CRITERION}`,
    '',
    input.issueRead
      ? `Judge ${ISSUE_CRITERION_ID} first, against the issue's text and not the contract: trace the reported problem to its cause in the code and check that the change acts there. The contract may have the cause wrong. When the change does what the contract asks and the issue's problem stays, answer ${ISSUE_CRITERION_ID} \`not_met\` and say in \`note\` where the two disagree.`
      : `The issue could not be read, so answer ${ISSUE_CRITERION_ID} \`unverified\`.`,
    ...(input.hasSpec
      ? [
          `Where the approved spec decided something different from the issue, the spec wins: what it left out or changed does not make ${ISSUE_CRITERION_ID} \`not_met\`.`,
        ]
      : []),
    'Statuses:',
    '- `met`: something in this commit shows it. Name it in `evidence`, as one of:',
    ...EVIDENCE_FORMAT,
    '- `not_met`: the change does not do it. Say why in `note`. It goes back to the implementer as a `high` finding, so do not repeat it in `findings`.',
    '- `unverified`: nothing you can read shows it either way, for example when only a running deployment would. Say in `note` what is missing. Never answer `met` for something you only assume.',
    "For a criterion that a CI check answers (the typecheck, the lint, a test suite), name the check. It may still be running: the merge waits for the commit's checks by itself.",
    '',
  ];
}

/** An unmet criterion as the finding the implementer gets. */
function criterionFinding(answer: FactoryCriterionAnswer): FactoryReviewFinding {
  const finding: FactoryReviewFinding = {
    severity: 'high',
    title: `Criterion not met: ${answer.text ?? answer.id}`.slice(0, 300),
    axis: 'spec',
  };
  if (answer.note) finding.detail = answer.note;
  return finding;
}

/**
 * The answers as they are stored: only the criteria asked about, each with its
 * text. An issue nobody could read leaves its problem unverified, whatever the
 * reviewer answered.
 */
export function settledCriteria(
  expected: readonly ReviewCriterion[],
  answers: readonly FactoryCriterionAnswer[],
  issueRead: boolean,
): FactoryCriterionAnswer[] {
  return expected.flatMap(({ id, text }) => {
    const answer = answers.find((a) => a.id === id);
    if (!answer) return [];
    if (id === ISSUE_CRITERION_ID && !issueRead) {
      return [{ id, text, status: 'unverified' as const, note: 'The issue could not be read.' }];
    }
    return [{ ...answer, text }];
  });
}

/** The findings of a result's unmet criteria. */
export function unmetCriteriaFindings(result: FactoryReviewResult): FactoryReviewFinding[] {
  return (result.criteria ?? [])
    .filter((answer) => answer.status === 'not_met')
    .map(criterionFinding);
}

function evidenceText(evidence: FactoryCriterionEvidence): string {
  switch (evidence.kind) {
    case 'test':
      return `test \`${evidence.path}\`: ${evidence.name}`;
    case 'code':
      return `\`${evidence.path}:${evidence.line}\``;
    case 'check':
      return `check \`${evidence.name}\``;
  }
}

const STATUS_TEXT = { met: 'met', not_met: 'not met', unverified: 'unverified' } as const;

/** The answers as a section of the pull request comment; null without any. */
export function criteriaComment(
  answers: readonly FactoryCriterionAnswer[] | undefined,
): string | null {
  if (!answers || answers.length === 0) return null;
  const lines = answers.map((answer) => {
    const evidence = answer.evidence ? ` (${evidenceText(answer.evidence)})` : '';
    const note = answer.note ? `\n  ${answer.note}` : '';
    return `- **${STATUS_TEXT[answer.status]}**: ${answer.text ?? answer.id}${evidence}${note}`;
  });
  return ['**Acceptance criteria**', ...lines].join('\n');
}
