import { describe, expect, test } from 'bun:test';

import {
  formatCodeRef,
  reconcileCodeTourProgress,
  codeTourDocumentSchema,
  codeTourNoteCount,
  codeTourReferencedFiles,
  codeTourRiskCount,
} from '../code-tour.js';

const validDoc = {
  title: 'Native Code Tour',
  summary: 'Adds guided code tours with interactive flow graphs.',
  baseBranch: 'main',
  headBranch: 'feat/codeTour',
  prNumber: 42,
  overviewFlow: {
    title: 'Data flow',
    direction: 'LR' as const,
    nodes: [
      {
        id: 'api',
        label: 'tRPC Router',
        kind: 'entry' as const,
        ref: { path: 'packages/api/src/routers/code-tours.ts', startLine: 15, endLine: 35 },
      },
      {
        id: 'svc',
        label: 'CodeTour Service',
        kind: 'process' as const,
        ref: { path: 'packages/server/src/services/code-tours/service.ts', startLine: 120 },
      },
    ],
    edges: [{ from: 'api', to: 'svc', label: 'upsert', style: 'solid' as const }],
  },
  risks: [
    {
      id: 'r1',
      severity: 'warning' as const,
      title: 'Migration 194',
      detail: 'Adds code_tours table.',
      ref: { path: 'packages/server/src/db/migrate.ts', startLine: 3550 },
    },
  ],
  steps: [
    {
      id: 's1',
      title: 'Shared contracts',
      summary: 'Defines Zod schemas and helpers.',
      category: 'architecture' as const,
      refs: [{ path: 'packages/shared/src/contracts/code-tour.ts', startLine: 1, endLine: 50 }],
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
      refs: [{ path: 'packages/client/src/components/code-tour/CodeTourPane.tsx' }],
    },
  ],
};

describe('codeTour contracts', () => {
  test('accepts a valid codeTour document and computes helpers', () => {
    const parsed = codeTourDocumentSchema.parse(validDoc);
    expect(parsed.steps).toHaveLength(2);
    expect(codeTourRiskCount(parsed)).toBe(1);
    expect(codeTourNoteCount(parsed)).toBe(1);
    expect(codeTourReferencedFiles(parsed)).toEqual([
      'packages/server/src/db/migrate.ts',
      'packages/api/src/routers/code-tours.ts',
      'packages/server/src/services/code-tours/service.ts',
      'packages/shared/src/contracts/code-tour.ts',
      'packages/client/src/components/code-tour/CodeTourPane.tsx',
    ]);
  });

  test('rejects invalid line ranges, duplicate step ids, and dangling flow edges', () => {
    expect(
      codeTourDocumentSchema.safeParse({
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
      codeTourDocumentSchema.safeParse({
        ...validDoc,
        steps: [validDoc.steps[0], validDoc.steps[0]],
      }).success,
    ).toBe(false);

    expect(
      codeTourDocumentSchema.safeParse({
        ...validDoc,
        overviewFlow: {
          nodes: [{ id: 'a', label: 'A' }],
          edges: [{ from: 'a', to: 'missing' }],
        },
      }).success,
    ).toBe(false);
  });

  test('reconciles reviewer progress across document updates', () => {
    const parsed = codeTourDocumentSchema.parse(validDoc);
    const reconciled = reconcileCodeTourProgress(parsed, {
      checkedStepIds: ['s1', 'removed-step'],
      checkedFiles: ['packages/shared/src/contracts/code-tour.ts', 'deleted.ts'],
      notes: { s1: 'Looks good', 'removed-step': 'Gone' },
    });
    expect(reconciled).toEqual({
      checkedStepIds: ['s1'],
      checkedFiles: ['packages/shared/src/contracts/code-tour.ts'],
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
