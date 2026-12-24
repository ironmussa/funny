import { describe, expect, test } from 'bun:test';

import {
  FINDINGS_PER_RUN,
  findingsOf,
  planFindings,
  type SeenFinding,
  type StoredFinding,
} from '../../services/automation-findings.js';

const seen = (...keys: string[]): SeenFinding[] => keys.map((key) => ({ key, content: key }));
const stored = (key: string, over: Partial<StoredFinding> = {}): StoredFinding => ({
  key,
  firstSeenAt: '2026-01-01',
  handledAt: null,
  goneAt: null,
  issueNumber: null,
  dismissedReason: null,
  ...over,
});
const keysOf = (findings: SeenFinding[]) => findings.map((finding) => finding.key);

describe('findingsOf', () => {
  test('a line is identified by its text, or by the id of a JSON object', () => {
    const [text, first, moved, noId] = [
      ['unused a.ts'],
      ['{"id":"a","line":1}'],
      ['{"id":"a","line":9}'],
      ['{"line":1}'],
    ].map((lines) => findingsOf(lines)[0]!.key);
    expect(first).toBe(moved);
    expect(new Set([text, first, noId]).size).toBe(3);
  });

  test('blank lines are dropped and a repeated finding counts once', () => {
    expect(findingsOf(['a', ' ', 'a ', 'b']).map((f) => f.content)).toEqual(['a', 'b']);
  });

  test('an id does not collide with a line of the same text', () => {
    expect(findingsOf(['a', '{"id":"a"}'])).toHaveLength(2);
  });
});

describe('planFindings', () => {
  test('one that comes back is not new when it was dismissed or its issue is open', () => {
    const back = { handledAt: '2026-01-02', goneAt: '2026-01-03' };
    const plan = planFindings(
      [
        stored('dismissed', { ...back, dismissedReason: 'used by a script' }),
        stored('open', { ...back, issueNumber: 7 }),
        stored('closed', { ...back, issueNumber: 8 }),
      ],
      seen('dismissed', 'open', 'closed'),
      new Set([7]),
    );
    expect(plan.settled).toEqual(['dismissed', 'open']);
    expect(keysOf(plan.batch)).toEqual(['closed']);
  });

  test('a finding is new, stays, goes and comes back', () => {
    const cases = [
      { name: 'new', stored: [], seen: ['a'], batch: ['a'], added: ['a'], returned: [], gone: [] },
      {
        name: 'pending from a run that failed',
        stored: [stored('a')],
        seen: ['a'],
        batch: ['a'],
        added: [],
        returned: [],
        gone: [],
      },
      {
        name: 'handled',
        stored: [stored('a', { handledAt: '2026-01-02' })],
        seen: ['a'],
        batch: [],
        added: [],
        returned: [],
        gone: [],
      },
      {
        name: 'gone',
        stored: [stored('a', { handledAt: '2026-01-02' })],
        seen: [],
        batch: [],
        added: [],
        returned: [],
        gone: ['a'],
      },
      {
        name: 'gone already',
        stored: [stored('a', { goneAt: '2026-01-02' })],
        seen: [],
        batch: [],
        added: [],
        returned: [],
        gone: [],
      },
      {
        name: 'back',
        stored: [stored('a', { handledAt: '2026-01-02', goneAt: '2026-01-03' })],
        seen: ['a'],
        batch: ['a'],
        added: [],
        returned: ['a'],
        gone: [],
      },
    ];
    for (const c of cases) {
      const plan = planFindings(c.stored, seen(...c.seen));
      expect({
        name: c.name,
        batch: keysOf(plan.batch),
        added: keysOf(plan.added),
        returned: keysOf(plan.returned),
        gone: plan.gone,
      }).toEqual({
        name: c.name,
        batch: c.batch,
        added: c.added,
        returned: c.returned,
        gone: c.gone,
      });
    }
  });

  test('the oldest come first, and the rest wait', () => {
    const many = Array.from({ length: 60 }, (_, i) => `n${i}`);
    const before = [stored('late', { firstSeenAt: '2026-02-02' }), stored('early')];
    const plan = planFindings(before, seen(...many, 'late', 'early'));
    expect(keysOf(plan.batch).slice(0, 3)).toEqual(['early', 'late', 'n0']);
    expect(plan.batch).toHaveLength(FINDINGS_PER_RUN);
    expect(plan.waiting).toBe(12);
  });
});
