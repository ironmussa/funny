/**
 * A run's stored risk reasons, grouped to be read. The server stores each one
 * as a line (`test-case-removed in <path>: <title>`), so a change that removes
 * forty tests of one file repeats the kind and the path forty times. Here each
 * kind and each path is said once. A line that is not one of those stays whole.
 */
import { displayRiskReason } from '@funny/shared/contracts/factory';

/** The kinds of finding the server reports about a file (`TestWeakeningKind`). */
const FINDING_KINDS = [
  'test-file-removed',
  'test-case-removed',
  'skip-marker',
  'focus-marker',
  'coverage-threshold',
  'ci-workflow',
  'test-change-unreadable',
] as const;

export type RiskFindingKind = (typeof FINDING_KINDS)[number];

export interface RiskFindingGroup {
  kind: RiskFindingKind;
  files: Array<{ path: string; details: string[] }>;
}

export interface GroupedRiskReasons {
  /** Reasons about the whole change (its size, a sensitive path, a contract risk). */
  general: string[];
  findings: RiskFindingGroup[];
  /** How many reasons the server left out of the list it stored. */
  more: number;
}

const FINDING = new RegExp(`^(${FINDING_KINDS.join('|')}) in (.+?): (.*)$`, 's');
const MORE = /^and (\d+) more$/;

export function groupRiskReasons(reasons: readonly string[]): GroupedRiskReasons {
  const general = new Set<string>();
  const kinds = new Map<RiskFindingKind, Map<string, Set<string>>>();
  let more = 0;
  for (const reason of reasons) {
    const left = MORE.exec(reason)?.[1];
    if (left) {
      more += Number(left);
      continue;
    }
    const match = FINDING.exec(reason);
    const kind = FINDING_KINDS.find((candidate) => candidate === match?.[1]);
    const path = match?.[2];
    if (!kind || !path) {
      general.add(displayRiskReason(reason));
      continue;
    }
    const files = kinds.get(kind) ?? new Map<string, Set<string>>();
    kinds.set(kind, files);
    files.set(path, (files.get(path) ?? new Set<string>()).add(match?.[3] ?? ''));
  }
  return {
    general: [...general],
    findings: [...kinds].map(([kind, files]) => ({
      kind,
      files: [...files].map(([path, details]) => ({
        path,
        // The heading already says it.
        details: [...details].filter((detail) => detail && detail !== 'test file deleted'),
      })),
    })),
    more,
  };
}
