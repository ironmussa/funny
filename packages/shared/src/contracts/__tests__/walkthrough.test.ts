import { describe, expect, test } from 'bun:test';

import {
  formatCodeRef,
  reconcileWalkthroughProgress,
  walkthroughDocumentSchema,
  walkthroughReferencedFiles,
  walkthroughRiskCount,
} from '../walkthrough.js';

const validDoc = {
  title: 'Native Review Walkthrough',
  summary: 'Adds guided review walkthroughs with interactive flow graphs.',
  baseBranch: 'main',
  headBranch: 'feat/walkthrough',
  prNumber: 42,
  overviewFlow: {
    title: 'Data flow',
    direction: 'LR' as const,
    nodes: [
      {
        id: 'api',
        label: 'tRPC Router',
        kind: 'entry' as const,
        ref: { path: 'packages/api/src/routers/walkthroughs.ts', startLine: 15, endLine: 35 },
      },
      {
        id: 'svc',
        label: 'Walkthrough Service',
        kind: 'process' as const,
        ref: { path: 'packages/server/src/services/walkthroughs/service.ts', startLine: 120 },
      },
    ],
    edges: [{ from: 'api', to: 'svc', label: 'upsert', style: 'solid' as const }],
  },
  risks: [
    {
      id: 'r1',
      severity: 'warning' as const,
      title: 'Migration 194',
      detail: 'Adds review_walkthroughs table.',
      ref: { path: 'packages/server/src/db/migrate.ts', startLine: 3550 },
    },
  ],
  steps: [
    {
      id: 's1',
      title: 'Shared contracts',
      summary: 'Defines Zod schemas and helpers.',
      category: 'architecture' as const,
      refs: [{ path: 'packages/shared/src/contracts/walkthrough.ts', startLine: 1, endLine: 50 }],
      callouts: [
        {
          id: 'c1',
          severity: 'info' as const,
          title: 'Strict validation',
          detail: 'Rejects unknown fields.',
        },
      ],
    },
    {
      id: 's2',
      title: 'UI panel',
      summary: 'Renders guided steps and SVG graph.',
      category: 'ui' as const,
      refs: [{ path: 'packages/client/src/components/walkthrough/WalkthroughPane.tsx' }],
    },
  ],
};

describe('walkthrough contracts', () => {
  test('accepts a valid walkthrough document and computes helpers', () => {
    const parsed = walkthroughDocumentSchema.parse(validDoc);
    expect(parsed.steps).toHaveLength(2);
    expect(walkthroughRiskCount(parsed)).toBe(2);
    expect(walkthroughReferencedFiles(parsed)).toEqual([
      'packages/server/src/db/migrate.ts',
      'packages/api/src/routers/walkthroughs.ts',
      'packages/server/src/services/walkthroughs/service.ts',
      'packages/shared/src/contracts/walkthrough.ts',
      'packages/client/src/components/walkthrough/WalkthroughPane.tsx',
    ]);
  });

  test('rejects invalid line ranges, duplicate step ids, and dangling flow edges', () => {
    expect(
      walkthroughDocumentSchema.safeParse({
        ...validDoc,
        steps: [
          {
            id: 's1',
            title: 'Bad ref',
            summary: 'endLine < startLine',
            refs: [{ path: 'a.ts', startLine: 20, endLine: 10 }],
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      walkthroughDocumentSchema.safeParse({
        ...validDoc,
        steps: [validDoc.steps[0], validDoc.steps[0]],
      }).success,
    ).toBe(false);

    expect(
      walkthroughDocumentSchema.safeParse({
        ...validDoc,
        overviewFlow: {
          nodes: [{ id: 'a', label: 'A' }],
          edges: [{ from: 'a', to: 'missing' }],
        },
      }).success,
    ).toBe(false);
  });

  test('reconciles reviewer progress across document updates', () => {
    const parsed = walkthroughDocumentSchema.parse(validDoc);
    const reconciled = reconcileWalkthroughProgress(parsed, {
      checkedStepIds: ['s1', 'removed-step'],
      checkedFiles: ['packages/shared/src/contracts/walkthrough.ts', 'deleted.ts'],
      notes: { s1: 'Looks good', 'removed-step': 'Gone' },
    });
    expect(reconciled).toEqual({
      checkedStepIds: ['s1'],
      checkedFiles: ['packages/shared/src/contracts/walkthrough.ts'],
      notes: { s1: 'Looks good' },
    });
  });

  test('formats code refs cleanly', () => {
    expect(formatCodeRef({ path: 'src/a.ts' })).toBe('src/a.ts');
    expect(formatCodeRef({ path: 'src/a.ts', startLine: 12 })).toBe('src/a.ts:12');
    expect(formatCodeRef({ path: 'src/a.ts', startLine: 12, endLine: 12 })).toBe('src/a.ts:12');
    expect(formatCodeRef({ path: 'src/a.ts', startLine: 12, endLine: 25 })).toBe('src/a.ts:12-25');
  });
});
