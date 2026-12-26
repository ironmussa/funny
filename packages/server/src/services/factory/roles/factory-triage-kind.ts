/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * The kind of change in triage's prompt and in what the implementer is told
 * (openspec factory-change-kinds, D6). A flow that allows no kind besides
 * `behavior` never mentions one.
 */

import type { FactoryChangeKind, FactoryTriage } from '@funny/shared/contracts/factory';
import { definedJsonFields } from '@funny/shared/json';
import type { ActionResult } from '@funny/workflows/compiler';

import { contractText } from './factory-review.js';

/** What each kind of change is, as triage is told (openspec factory-change-kinds, D6). */
const KIND_DEFINITIONS = {
  behavior: '`behavior`: a user or a caller sees something change, a bug fix included.',
  tests:
    '`tests`: only tests change, the code they test is right (a flaky or outdated test, a missing one).',
  cleanup:
    '`cleanup`: code is removed, moved or merged, and nothing a user or a caller can see changes (dead code, a duplicate, a dependency nobody uses).',
} satisfies Record<FactoryChangeKind, string>;

/** Ask for the kind of change, when the flow allows one besides `behavior`. */
export function changeKindRule(allowed: readonly FactoryChangeKind[]): string[] {
  if (allowed.length === 0) return [];
  const kinds = (['behavior', 'tests', 'cleanup'] as const).filter(
    (kind) => kind === 'behavior' || allowed.includes(kind),
  );
  return [
    `Set \`changeKind\` to the kind of change the issue asks for: ${kinds.map((kind) => KIND_DEFINITIONS[kind]).join(' ')} It decides whether the change needs a regression test, so answer \`behavior\` when in doubt, and when the issue asks for a fix and a cleanup together. Judge by what the change does, not by what the issue calls it. The factory checks your answer against the files of the pull request.`,
  ];
}

/** Triage's answer format, with the kind when the flow allows one. */
export const withChangeKind = (format: string, allowed: readonly FactoryChangeKind[]): string =>
  allowed.length === 0
    ? format
    : format.replace('"lintRules": [] }', '"lintRules": [], "changeKind": "behavior" }');

/** What triage reads of the kind of change. */
export interface ChangeKindDeps {
  /**
   * The kinds of change the flow's proof step allows besides `behavior`
   * (openspec factory-change-kinds): triage names one only when there are any.
   */
  changeKinds?: readonly FactoryChangeKind[];
  /** The kind of change the run is taken as now (a member's word, else triage's). */
  changeKind?(): Promise<FactoryChangeKind>;
}

/** The kind the implementer is told: the run's, when its flow allows it. */
async function implementedKind(deps: ChangeKindDeps): Promise<FactoryChangeKind> {
  const kind = (await deps.changeKind?.()) ?? 'behavior';
  return deps.changeKinds?.includes(kind) ? kind : 'behavior';
}

/** The run goes on: with its contract as text, or without one. */
export async function proceed(deps: ChangeKindDeps, triage: FactoryTriage): Promise<ActionResult> {
  const contract = triage.decision === 'ready' ? triage.contract : undefined;
  return {
    ok: true,
    output: triage.decision,
    metadata: definedJsonFields({
      decision: triage.decision,
      contract: contract ? contractText(contract, { kind: await implementedKind(deps) }) : '',
      threadId: triage.threadId,
    }),
  };
}
