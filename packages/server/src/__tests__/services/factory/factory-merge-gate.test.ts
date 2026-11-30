import { describe, expect, test } from 'bun:test';

import type {
  FactoryRegressionProof,
  FactoryReviewVerdict,
  FactoryRisk,
} from '@funny/shared/contracts/factory';

import {
  mergeGate,
  type MergeGateInput,
} from '../../../services/factory/landing/factory-merge-gate.js';

const SHA = 'head000';
const OTHER = 'prev000';

const review = (sha: string, verdict: 'pass' | 'fail' = 'pass'): FactoryReviewVerdict => ({
  sha,
  verdict,
  findings: [],
  reviewedAt: '2026-11-30T00:00:00.000Z',
});
const risk = (sha: string, level: 'low' | 'high' = 'low'): FactoryRisk => ({
  headSha: sha,
  level,
  reasons: level === 'high' ? ['touches .funny/**'] : [],
});
const proof = (
  sha: string,
  verdict: FactoryRegressionProof['verdict'] = 'pass',
  allowsMerge?: boolean,
): FactoryRegressionProof => {
  const record: FactoryRegressionProof = {
    headSha: sha,
    verdict,
    ranAt: '2026-11-30T00:00:00.000Z',
  };
  if (allowsMerge !== undefined) record.allowsMerge = allowsMerge;
  return record;
};

/** Every record covers the head: the gate merges. */
const ready: MergeGateInput = {
  sha: SHA,
  reviews: [review(OTHER, 'fail'), review(SHA)],
  risk: risk(SHA),
  approvedSha: null,
  regressionProof: proof(SHA, 'pass', true),
  autoMerge: 'low_risk',
  requireReview: true,
  requireRegressionProof: true,
};

describe('mergeGate', () => {
  const cases: [string, Partial<MergeGateInput>, ReturnType<typeof mergeGate>][] = [
    ['every record covers the head', {}, { kind: 'merge' }],
    ['no review', { reviews: [] }, { kind: 'not-ready', missing: 'review' }],
    [
      'only a review of another commit',
      { reviews: [review(OTHER)] },
      { kind: 'not-ready', missing: 'review' },
    ],
    [
      'a failed review',
      { reviews: [review(SHA, 'fail')] },
      { kind: 'hold', reason: 'review failed' },
    ],
    ['no review needed', { reviews: [], requireReview: false }, { kind: 'merge' }],
    ['no risk class', { risk: null }, { kind: 'not-ready', missing: 'risk' }],
    [
      'a risk class of another commit',
      { risk: risk(OTHER) },
      { kind: 'not-ready', missing: 'risk' },
    ],
    [
      'high risk',
      { risk: risk(SHA, 'high') },
      { kind: 'hold', reason: 'high risk', riskReasons: ['touches .funny/**'] },
    ],
    [
      'high risk, approval of another commit',
      { risk: risk(SHA, 'high'), approvedSha: OTHER },
      { kind: 'hold', reason: 'high risk', riskReasons: ['touches .funny/**'] },
    ],
    [
      'high risk, approval of the head',
      { risk: risk(SHA, 'high'), approvedSha: SHA },
      { kind: 'merge' },
    ],
    [
      'high risk, factory merges all',
      { risk: risk(SHA, 'high'), autoMerge: 'all' },
      { kind: 'merge' },
    ],
    ['no risk class, factory merges all', { risk: null, autoMerge: 'all' }, { kind: 'merge' }],
    ['no proof', { regressionProof: null }, { kind: 'not-ready', missing: 'proof' }],
    [
      'a proof of another commit',
      { regressionProof: proof(OTHER) },
      { kind: 'not-ready', missing: 'proof' },
    ],
    [
      'a failed proof',
      { regressionProof: proof(SHA, 'fail', false) },
      { kind: 'not-ready', missing: 'proof' },
    ],
    [
      'a skip that allows the merge',
      { regressionProof: proof(SHA, 'skipped', true) },
      { kind: 'merge' },
    ],
    [
      'a skip when a test is needed',
      { regressionProof: proof(SHA, 'skipped', false) },
      { kind: 'not-ready', missing: 'proof' },
    ],
    [
      'an old passing proof (no allowsMerge)',
      { regressionProof: proof(SHA, 'pass') },
      { kind: 'merge' },
    ],
    [
      'an old skipped proof (no allowsMerge)',
      { regressionProof: proof(SHA, 'skipped') },
      { kind: 'not-ready', missing: 'proof' },
    ],
    [
      'no proof needed',
      { regressionProof: null, requireRegressionProof: false },
      { kind: 'merge' },
    ],
    [
      'review checked before risk and proof',
      { reviews: [], risk: null, regressionProof: null },
      { kind: 'not-ready', missing: 'review' },
    ],
    [
      'risk checked before proof',
      { risk: risk(SHA, 'high'), regressionProof: null },
      { kind: 'hold', reason: 'high risk', riskReasons: ['touches .funny/**'] },
    ],
  ];

  for (const [name, change, answer] of cases) {
    test(name, () => {
      expect(mergeGate({ ...ready, ...change })).toEqual(answer);
    });
  }
});
