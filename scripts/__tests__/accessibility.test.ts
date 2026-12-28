import { expect, test } from 'bun:test';

import { accessibilityFindings } from '../accessibility';

const problem = (rule: string, filename: string, line: number) => ({
  ...{ code: `jsx-a11y(${rule})`, message: `About ${rule}`, filename },
  labels: [{ span: { line } }],
});

test('one finding per rule and file, the file with most first, without tests nor stories', () => {
  const found = accessibilityFindings([
    problem('alt-text', 'src/A.tsx', 4),
    problem('aria-role', 'src/B.tsx', 9),
    problem('aria-role', 'src/B.tsx', 2),
    problem('alt-text', 'src/B.stories.tsx', 1),
    problem('alt-text', 'src/__tests__/B.tsx', 1),
  ]);
  expect(found.map((line) => JSON.parse(line))).toEqual([
    { id: 'accessibility:aria-role:src/B.tsx', rule: 'About aria-role', lines: [2, 9] },
    { id: 'accessibility:alt-text:src/A.tsx', rule: 'About alt-text', lines: [4] },
  ]);
});
