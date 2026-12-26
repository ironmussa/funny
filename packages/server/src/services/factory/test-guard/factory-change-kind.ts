/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * What the regression proof of a commit must show (openspec
 * factory-change-kinds, D2 and D4). The kind of change is a claim, triage's or
 * a member's: it holds only when the flow allows it and the pull request's
 * files agree. Otherwise the change is proved as `behavior`, the strict proof.
 * No agent result is an input besides the claim.
 */

import type { FactoryChangeKind } from '@funny/shared/contracts/factory';
import { matchesGlobList, proofSupportGlobs } from '@funny/shared/regression-proof-globs';
import type { RegressionProofOpts } from '@funny/workflows/compiler';

import type { PullRequestFile, PullRequestFiles } from '../host/index.js';
import { lintCleanupRefusals, named } from './factory-risk.js';
import { checkTestWeakening } from './factory-test-weakening.js';

export interface ProofPlan {
  /** The kind the commit is proved as. */
  kind: FactoryChangeKind;
  /** Why the claimed kind does not hold; null when it does, or `behavior` was claimed. */
  refusal: string | null;
  /**
   * Every changed file is one the proof copies onto the base commit, so the
   * base would be the head: the tests cannot fail there.
   */
  impossible: boolean;
}

type ProofGlobs = Pick<RegressionProofOpts, 'rules' | 'supportGlobs' | 'changeKinds'>;

const KIND_WORDS = {
  tests: 'a change to tests only',
  cleanup: 'a cleanup',
} satisfies Record<Exclude<FactoryChangeKind, 'behavior'>, string>;

/** How the proof's globs class a changed file. */
function proofFiles(globs: ProofGlobs) {
  const support = proofSupportGlobs(globs.supportGlobs);
  const isTest = (path: string) => globs.rules.some((rule) => matchesGlobList(path, rule.globs));
  const isProofFile = (file: PullRequestFile) =>
    [file.path, file.previousPath ?? file.path].every(
      (path) => isTest(path) || matchesGlobList(path, support),
    );
  return { isTest, isProofFile };
}

/** What the weakened-tests check found, as one refusal; null when nothing. */
function weakenedTests(change: PullRequestFiles): string | null {
  const [first] = checkTestWeakening(change);
  if (!first) return null;
  return `it weakens a test${first.path ? ` in ${first.path}` : ''} (${first.kind}: ${first.detail})`;
}

function testsRefusal(globs: ProofGlobs, change: PullRequestFiles): string | null {
  const { isTest, isProofFile } = proofFiles(globs);
  const others = change.files.filter((file) => !isProofFile(file)).map((file) => file.path);
  if (others.length > 0) return `it changes ${named(others)}`;
  if (!change.files.some((file) => isTest(file.path)))
    return 'it changes no test the proof can run';
  return weakenedTests(change);
}

function cleanupRefusal(change: PullRequestFiles): string | null {
  return weakenedTests(change) ?? lintCleanupRefusals({ change, everyCode: true })[0]?.text ?? null;
}

/** Why `kind` does not hold for the change; null when it does. */
function refusalOf(
  kind: Exclude<FactoryChangeKind, 'behavior'>,
  globs: ProofGlobs,
  change: PullRequestFiles | null,
): string | null {
  if (!change || change.truncated) return 'its list of files could not be read whole';
  return kind === 'tests' ? testsRefusal(globs, change) : cleanupRefusal(change);
}

/**
 * Whether the tests cannot fail on the base commit: the change only adds or
 * edits files the proof copies there. A removed or renamed file is not copied,
 * so with one the proof runs as usual.
 */
function cannotFailOnBase(globs: ProofGlobs, change: PullRequestFiles | null): boolean {
  if (!change || change.truncated) return false;
  const { isTest, isProofFile } = proofFiles(globs);
  return (
    change.files.some((file) => isTest(file.path)) &&
    change.files.every(
      (file) => (file.status === 'added' || file.status === 'modified') && isProofFile(file),
    )
  );
}

/** What to prove of a commit, from the claimed kind, the flow's proof step and the change (null: unread). */
export function proofPlanOf(
  claimed: FactoryChangeKind,
  globs: ProofGlobs,
  change: PullRequestFiles | null,
): ProofPlan {
  const behavior = (refusal: string | null): ProofPlan => ({
    kind: 'behavior',
    refusal,
    impossible: cannotFailOnBase(globs, change),
  });
  // A kind the flow does not allow is no claim at all.
  if (claimed === 'behavior' || !globs.changeKinds?.includes(claimed)) return behavior(null);
  const why = refusalOf(claimed, globs, change);
  return why
    ? behavior(`This was taken as ${KIND_WORDS[claimed]}, but ${why}.`)
    : { kind: claimed, refusal: null, impossible: false };
}
