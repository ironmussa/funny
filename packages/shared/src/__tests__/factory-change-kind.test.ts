import { describe, expect, test } from 'bun:test';

import {
  factoryContractSchema,
  runChangeKind,
  type FactoryChangeKind,
  type FactoryTriage,
} from '../contracts/factory.js';

const contract = { acceptanceCriteria: ['no flake'], likelyPaths: [], riskHints: [] };
const triaged = (changeKind?: FactoryChangeKind, over: Partial<FactoryTriage> = {}) =>
  ({
    decision: 'ready',
    at: '2026-12-25T00:00:00.000Z',
    contract: { ...contract, ...(changeKind && { changeKind }) },
    ...over,
  }) satisfies FactoryTriage;

describe('the kind of change of a run', () => {
  test('a contract stored before kinds parses, and an unknown kind does not', () => {
    expect(factoryContractSchema.safeParse(contract).success).toBe(true);
    expect(factoryContractSchema.safeParse({ ...contract, changeKind: 'tests' }).success).toBe(
      true,
    );
    expect(factoryContractSchema.safeParse({ ...contract, changeKind: 'docs' }).success).toBe(
      false,
    );
  });

  test("a member's word takes the place of triage's, and nobody's reads as behavior", () => {
    const member = {
      kind: 'behavior' as const,
      userId: 'alice',
      at: '2026-12-25T00:00:00.000Z',
    };
    expect(runChangeKind({ triage: null, changeKind: null })).toEqual({
      kind: 'behavior',
      by: null,
    });
    expect(runChangeKind({ triage: triaged(), changeKind: null })).toEqual({
      kind: 'behavior',
      by: null,
    });
    expect(runChangeKind({ triage: triaged('tests'), changeKind: null })).toEqual({
      kind: 'tests',
      by: 'triage',
    });
    expect(runChangeKind({ triage: triaged('tests'), changeKind: member })).toEqual({
      kind: 'behavior',
      by: 'member',
    });
  });

  test("an approved spec's contract names no kind", () => {
    const triage = triaged('cleanup', { fromSpec: true });
    expect(runChangeKind({ triage, changeKind: null }).kind).toBe('behavior');
  });
});
