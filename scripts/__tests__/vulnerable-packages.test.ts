import { expect, test } from 'bun:test';

import { ignoredIn, installedVersions, vulnerableFindings } from '../vulnerable-packages';

const LOCK = `{
  "packages": {
    "hono": ["hono@4.1.0", "", {}, "sha512-a"],
    "@x/a/hono": ["hono@5.0.0", "", {}, "sha512-b"],
    "@x/hono": ["@x/hono@9.0.0", "", {}, "sha512-c"],
  }
}`;
const advisory = (id: string, severity: string) => ({
  ...{ severity, title: 'A title', vulnerable_versions: '<4.2.0' },
  url: `https://github.com/advisories/${id}`,
});

test('reads the ignored advisories of a workflow, each once', () => {
  expect(
    ignoredIn('# --ignore GHSA-aaaa-1: why\nrun: bun audit --ignore GHSA-aaaa-1 --ignore=GHSA-b-2'),
  ).toEqual(['GHSA-aaaa-1', 'GHSA-b-2']);
});

test('the versions of the package itself, not of one with a similar name', () => {
  expect(installedVersions(LOCK, 'hono')).toEqual(['4.1.0', '5.0.0']);
  expect(installedVersions(LOCK, '@x/hono')).toEqual(['9.0.0']);
});

test('the most severe first, then the ignores that no longer apply', () => {
  const report = {
    hono: [advisory('GHSA-low', 'low')],
    '@x/hono': [advisory('GHSA-high', 'high')],
  };
  const found = vulnerableFindings(report, ['GHSA-low', 'GHSA-gone'], LOCK);
  expect(found.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({ id: 'vulnerable-package:@x/hono:GHSA-high', ignoredInCI: false }),
    expect.objectContaining({
      ...{ id: 'vulnerable-package:hono:GHSA-low', ignoredInCI: true },
      installed: ['4.1.0', '5.0.0'],
    }),
    { id: 'unneeded-ignore:GHSA-gone', file: '.github/workflows/security.yml' },
  ]);
});
