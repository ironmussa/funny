import { describe, expect, test } from 'bun:test';

import { baselineFinding, suppressionFindings, suppressionIn } from '../old-suppressions';

const FILE = 'packages/client/src/a.tsx';
const TEST = 'packages/client/src/__tests__/a.test.ts';
const read = (text: string, file = FILE) => suppressionIn({ file, text });

describe('the suppression of a line', () => {
  test.each([
    ['// eslint-disable-next-line max-lines', { rule: 'eslint-disable max-lines' }],
    ['/* eslint-disable max-lines */', { rule: 'eslint-disable max-lines' }],
    [
      'run(); // oxlint-disable-line a/b, c -- it is a stub',
      { rule: 'oxlint-disable a/b, c', reason: 'it is a stub' },
    ],
    ['{/* react-doctor-disable-next-line x */}', { rule: 'react-doctor-disable x' }],
    [
      '// fallow-ignore-start complexity -- old',
      { rule: 'fallow-ignore complexity', reason: 'old' },
    ],
    ['// @ts-ignore — loose type', { rule: '@ts-ignore', reason: 'loose type' }],
    ['// ui-rules-allow: iOS zoom', { rule: 'ui-rules-allow', reason: 'iOS zoom' }],
    ['// TODO: share it', { rule: 'TODO', reason: 'share it' }],
  ])('%s', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  test.each([
    ["const text = 'rg TODO src';", FILE],
    ["  '+// eslint-disable-next-line max-lines',", FILE],
    ['/(eslint-disable|@ts-ignore)/;', FILE],
    ['// @ts-expect-error a string is not an id', TEST],
    ['// fallow-ignore-next-line code-duplication', 'packages/shared/src/db/schema.pg.ts'],
  ])('is not one: %s', (text, file) => {
    expect(read(text, file)).toBeNull();
  });
});

describe('the findings', () => {
  const line = (number: number, text: string, since: string) => ({
    file: FILE,
    line: number,
    text,
    since,
  });
  const findings = (lines: ReturnType<typeof line>[], unused: string[] = []) =>
    suppressionFindings(lines, new Set(unused), '2026-09-01').map((finding) => JSON.parse(finding));

  test('an old comment is one per file and rule, and a new one is not a finding', () => {
    const lines = [
      line(5, '// @ts-ignore', '2026-09-01'),
      line(9, '// @ts-ignore -- why', '2026-03-01'),
      line(20, '// TODO: later', '2026-09-02'),
    ];
    expect(findings(lines)).toEqual([
      {
        id: `suppression:@ts-ignore:${FILE}`,
        since: '2026-03-01',
        count: 2,
        places: [{ line: 5 }, { line: 9, reason: 'why' }],
      },
    ]);
  });

  test('the unused ones are one finding of any age, except for rules React Doctor runs', () => {
    const lines = [
      line(1, '// eslint-disable-next-line no-new', '2026-12-01'),
      line(2, '// oxlint-disable-next-line react-doctor/no-danger', '2026-12-01'),
      line(3, '// oxlint-disable-next-line no-new', '2026-01-01'),
    ];
    const unused = lines.map((entry) => `${FILE}:${entry.line}`);
    expect(findings(lines, unused)).toEqual([
      { id: 'unused-suppressions', count: 2, places: [`${FILE}:1`, `${FILE}:3`] },
    ]);
  });

  test('a long list of unused ones fits in what funny keeps, with its true count', () => {
    const lines = Array.from({ length: 300 }, (_, i) =>
      line(i + 1, '// eslint-disable-line no-new', '2026-12-01'),
    );
    const unused = new Set(lines.map((entry) => `${FILE}:${entry.line}`));
    const [finding = ''] = suppressionFindings(lines, unused, '2026-09-01');
    expect(finding.length).toBeLessThan(3_500);
    expect(JSON.parse(finding).count).toBe(300);
  });
});

test('a baseline is a finding while it excuses something', () => {
  const header = '# Last refreshed: 2026-06-20T07:22:46.350Z\n# Total: 2\n\n';
  expect(JSON.parse(baselineFinding('.fitness/a.txt', `${header}x\ny\n`) ?? '')).toEqual({
    id: 'baseline:.fitness/a.txt',
    excused: 2,
    refreshed: '2026-06-20',
  });
  expect(baselineFinding('.fitness/a.txt', header)).toBeNull();
});
