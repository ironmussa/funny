import { describe, expect, test } from 'bun:test';

import '@/i18n/config';
import { render, screen, within } from '@testing-library/react';

import { FactoryRiskReasons } from '@/components/thread/FactoryRiskReasons';
import { groupRiskReasons } from '@/lib/factory-risk-reasons';

const FILE = 'src/__tests__/MessageStream.test.tsx';
const REASONS = [
  'test-file-removed in src/a.test.ts: test file deleted',
  'test-file-removed in src/b.test.ts: renamed to src/b.ts',
  `test-case-removed in ${FILE}: sticky: keeps the bottom`,
  `test-case-removed in ${FILE}: restores the scroll`,
  '1511 changed lines outside tests and docs (more than 400)',
  'and 31 more',
];

describe('groupRiskReasons', () => {
  test('names each kind and file once, and keeps other reasons whole', () => {
    expect(groupRiskReasons(REASONS)).toEqual({
      general: ['1511 changed lines outside tests and docs (more than 400)'],
      findings: [
        {
          kind: 'test-file-removed',
          files: [
            { path: 'src/a.test.ts', details: [] },
            { path: 'src/b.test.ts', details: ['renamed to src/b.ts'] },
          ],
        },
        {
          kind: 'test-case-removed',
          files: [{ path: FILE, details: ['sticky: keeps the bottom', 'restores the scroll'] }],
        },
      ],
      more: 31,
    });
  });

  test('a kind it does not know is shown as stored', () => {
    const reason = 'new-kind in src/a.ts: something';
    expect(groupRiskReasons([reason])).toEqual({ general: [reason], findings: [], more: 0 });
  });
});

test('shows a file once above its tests, and links to what the list left out', () => {
  render(
    <FactoryRiskReasons reasons={REASONS} prUrl="https://github.com/o/r/pull/9" testId="risk" />,
  );
  const removed = screen.getByTestId('risk-test-case-removed');
  expect(within(removed).getAllByText(FILE)).toHaveLength(1);
  expect(removed).toHaveTextContent('restores the scroll');
  expect(screen.getByTestId('risk')).toHaveTextContent('and 31 more');
  expect(screen.getByTestId('risk-changes')).toHaveAttribute(
    'href',
    'https://github.com/o/r/pull/9/files',
  );
});
