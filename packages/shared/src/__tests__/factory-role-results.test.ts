import { describe, expect, test } from 'bun:test';

import {
  blockingReviewFindings,
  contractOf,
  factoryReviewResultSchema,
  factoryReviewVerdictSchema,
  factoryTriageResultSchema,
  reviewAllowsMerge,
} from '../contracts/factory.js';

const SHA = 'a'.repeat(40);

describe('factoryReviewResultSchema', () => {
  test('accepts a pass without findings', () => {
    const parsed = factoryReviewResultSchema.parse({ sha: SHA, verdict: 'pass' });
    expect(parsed.findings).toEqual([]);
  });

  test('accepts findings with a severity and drops unknown fields', () => {
    const parsed = factoryReviewResultSchema.parse({
      sha: SHA,
      verdict: 'fail',
      confidence: 0.9,
      findings: [{ severity: 'high', title: 'Null deref', path: 'src/a.ts', line: 3 }],
    });
    expect(parsed).toEqual({
      sha: SHA,
      verdict: 'fail',
      findings: [{ severity: 'high', title: 'Null deref', path: 'src/a.ts', line: 3 }],
    });
  });

  test('refuses a result without the commit', () => {
    expect(factoryReviewResultSchema.safeParse({ verdict: 'pass' }).success).toBe(false);
  });

  test('refuses an empty commit', () => {
    expect(factoryReviewResultSchema.safeParse({ sha: ' ', verdict: 'pass' }).success).toBe(false);
  });

  test('refuses a result without a verdict', () => {
    expect(factoryReviewResultSchema.safeParse({ sha: SHA }).success).toBe(false);
  });

  test('refuses a finding with an unknown severity', () => {
    const result = factoryReviewResultSchema.safeParse({
      sha: SHA,
      verdict: 'fail',
      findings: [{ severity: 'blocker', title: 'x' }],
    });
    expect(result.success).toBe(false);
  });
});

describe('the criteria of a review result', () => {
  const evidence = { kind: 'test', path: 'src/a.test.ts', name: 'adds' };
  const accepts = (criterion: Record<string, unknown>) =>
    factoryReviewResultSchema.safeParse({
      sha: SHA,
      verdict: 'pass',
      criteria: [{ id: 'C1', ...criterion }],
    }).success;

  test('met needs evidence', () => {
    expect(accepts({ status: 'met', evidence })).toBe(true);
    expect(accepts({ status: 'met', note: 'I read it' })).toBe(false);
  });

  test('not met and unverified need a note', () => {
    for (const status of ['not_met', 'unverified']) {
      expect(accepts({ status, note: 'Only production shows it' })).toBe(true);
      expect(accepts({ status, evidence })).toBe(false);
      expect(accepts({ status, note: '  ' })).toBe(false);
    }
  });

  test('evidence is a test, a place in the code or a check, each with its reference', () => {
    const met = (value: unknown) => accepts({ status: 'met', evidence: value });
    expect(met({ kind: 'code', path: 'src/a.ts', line: 3 })).toBe(true);
    expect(met({ kind: 'check', name: 'typecheck' })).toBe(true);
    expect(met({ kind: 'code', path: 'src/a.ts' })).toBe(false);
    expect(met({ kind: 'test', path: 'src/a.test.ts' })).toBe(false);
    expect(met({ kind: 'opinion', name: 'looks right' })).toBe(false);
  });

  test('a verdict stored before criteria were answered still parses', () => {
    const stored = { sha: SHA, verdict: 'pass', reviewedAt: '2026-11-22T00:00:00.000Z' };
    expect(factoryReviewVerdictSchema.parse(stored).criteria).toBeUndefined();
  });
});

describe('reviewAllowsMerge', () => {
  const review = (verdict: 'pass' | 'fail', severities: string[]) =>
    factoryReviewResultSchema.parse({
      sha: SHA,
      verdict,
      findings: severities.map((severity) => ({ severity, title: severity })),
    });

  test('a pass allows it', () => {
    expect(reviewAllowsMerge(review('pass', ['high']))).toBe(true);
  });

  test('a fail with a critical or high finding blocks', () => {
    expect(reviewAllowsMerge(review('fail', ['low', 'high']))).toBe(false);
    expect(reviewAllowsMerge(review('fail', ['critical']))).toBe(false);
    expect(blockingReviewFindings(review('fail', ['low', 'high'])).map((f) => f.severity)).toEqual([
      'high',
    ]);
  });

  test('a fail with only lower findings is a pass with comments', () => {
    expect(reviewAllowsMerge(review('fail', ['medium', 'low']))).toBe(true);
  });

  test('a high defects finding blocks, a low one does not', () => {
    const defects = (severity: string) =>
      factoryReviewResultSchema.parse({
        sha: SHA,
        verdict: 'fail',
        findings: [{ severity, title: 'Reads any user', axis: 'defects' }],
      });
    expect(reviewAllowsMerge(defects('high'))).toBe(false);
    expect(reviewAllowsMerge(defects('low'))).toBe(true);
  });

  test('a stored verdict of the other axes, or without one, keeps its effect', () => {
    const stored = (finding: Record<string, string>) =>
      reviewAllowsMerge(
        factoryReviewResultSchema.parse({
          sha: SHA,
          verdict: 'fail',
          findings: [{ severity: 'high', title: 'x', ...finding }],
        }),
      );
    expect(stored({})).toBe(false);
    expect(stored({ axis: 'spec' })).toBe(false);
    expect(stored({ axis: 'standards', rule: 'CLAUDE.md: no throw' })).toBe(false);
    expect(stored({ axis: 'standards' })).toBe(true);
  });

  test('a fail without findings blocks', () => {
    expect(reviewAllowsMerge(review('fail', []))).toBe(false);
  });
});

describe('factoryTriageResultSchema', () => {
  const contract = { acceptanceCriteria: ['Negative numbers are summed'] };

  test('ready carries a contract; paths and hints default to none', () => {
    expect(factoryTriageResultSchema.parse({ decision: 'ready', contract })).toEqual({
      decision: 'ready',
      contract: { ...contract, likelyPaths: [], riskHints: [] },
    });
  });

  test('ready without acceptance criteria is refused', () => {
    expect(factoryTriageResultSchema.safeParse({ decision: 'ready' }).success).toBe(false);
    expect(
      factoryTriageResultSchema.safeParse({
        decision: 'ready',
        contract: { acceptanceCriteria: [] },
      }).success,
    ).toBe(false);
  });

  test('needs_info carries questions, too_big a split', () => {
    expect(
      factoryTriageResultSchema.parse({ decision: 'needs_info', questions: ['Which API?'] }),
    ).toEqual({ decision: 'needs_info', questions: ['Which API?'] });
    expect(
      factoryTriageResultSchema.parse({ decision: 'too_big', parts: ['Schema', 'UI'] }),
    ).toEqual({ decision: 'too_big', parts: ['Schema', 'UI'], existing: [] });
    expect(factoryTriageResultSchema.safeParse({ decision: 'needs_info' }).success).toBe(false);
    expect(factoryTriageResultSchema.safeParse({ decision: 'too_big', parts: [] }).success).toBe(
      false,
    ); // A tracking issue whose work is all in issues that exist: nothing new to open.
    expect(factoryTriageResultSchema.parse({ decision: 'too_big', existing: [461, 462] })).toEqual({
      decision: 'too_big',
      parts: [],
      existing: [461, 462],
    });
  });

  test('an unknown decision is refused', () => {
    expect(factoryTriageResultSchema.safeParse({ decision: 'maybe' }).success).toBe(false);
  });

  test('a run has a contract only when triage was ready', () => {
    const at = '2026-11-22T00:00:00.000Z';
    const full = { ...contract, likelyPaths: [], riskHints: [] };
    expect(contractOf({ triage: { decision: 'ready', at, contract: full } })).toEqual(full);
    expect(contractOf({ triage: { decision: 'needs_info', at, items: ['?'] } })).toBeNull();
    expect(contractOf({ triage: { decision: 'none', at } })).toBeNull();
    expect(contractOf({ triage: null })).toBeNull();
  });
});
