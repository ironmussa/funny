import { describe, expect, test } from 'bun:test';

import { itemSummary } from '../../routes/github/issues.js';

const raw = {
  number: 7,
  title: 'Fix the graph',
  state: 'closed' as const,
  html_url: 'https://github.com/o/r/issues/7',
};

describe('itemSummary', () => {
  test('tells an issue from a pull request', () => {
    expect(itemSummary(raw)).toMatchObject({ kind: 'issue', state: 'closed' });
    expect(itemSummary({ ...raw, pull_request: { merged_at: null } })).toMatchObject({
      kind: 'pr',
      state: 'closed',
    });
  });

  test('a merged pull request is merged, not closed', () => {
    expect(
      itemSummary({ ...raw, pull_request: { merged_at: '2026-12-24T00:00:00Z' } }),
    ).toMatchObject({ kind: 'pr', state: 'merged' });
  });
});
