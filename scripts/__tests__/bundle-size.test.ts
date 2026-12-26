import { expect, test } from 'bun:test';

import { bundleFindings, packageOf, startupChunks, type Chunk } from '../bundle-size';

const installed = (name: string, version: string) =>
  `/repo/node_modules/.bun/${name.replace('/', '+')}@${version}+0a1b/node_modules/${name}/index.js`;

const chunk = (
  fileName: string,
  modules: Record<string, number>,
  imports: string[] = [],
): Chunk => ({
  ...{ fileName, imports, code: fileName },
  modules: Object.fromEntries(
    Object.entries(modules).map(([id, kb]) => [id, { renderedLength: kb * 1024 }]),
  ),
});
const build = (vendor: Record<string, number>, lazy: Record<string, number> = {}) => [
  chunk('assets/index-aaaaaaaa.js', { '/repo/packages/client/src/main.tsx': 1 }),
  chunk('assets/App-bbbbbbbb.js', { '/repo/packages/client/src/App.tsx': 1 }, ['assets/vendor.js']),
  chunk('assets/vendor.js', vendor),
  chunk('assets/lazy.js', lazy),
];
const findings = (chunks: Chunk[], budgetKb?: number) =>
  bundleFindings(chunks, budgetKb).map((line) => JSON.parse(line));

test('the startup is what main and App import, not what loads later', () => {
  expect(
    startupChunks(build({}))
      .map(({ fileName }) => fileName)
      .sort(),
  ).toEqual(['assets/App-bbbbbbbb.js', 'assets/index-aaaaaaaa.js', 'assets/vendor.js']);
  expect(() => startupChunks([chunk('assets/a.js', {})])).toThrow('main.tsx');
});

test('the package and version of a module', () => {
  expect(packageOf('/repo/packages/client/src/main.tsx')).toBeNull();
  expect(packageOf(installed('zod', '4.1.0'))).toEqual({ name: 'zod', version: '4.1.0' });
  expect(packageOf('/repo/node_modules/@tanstack/db/a.js')?.name).toBe('@tanstack/db');
});

test('a large package of the startup is a finding; one that loads later is not', () => {
  const zod = installed('zod', '4.1.0');
  expect(findings(build({ [zod]: 150 }))).toEqual([{ id: 'startup-package:zod', kb: 150 }]);
  expect(findings(build({ [zod]: 149 }))).toEqual([]);
  expect(findings(build({}, { [zod]: 900 }))).toEqual([]);
  expect(findings(build({ [installed('react-dom', '19.0.0')]: 900 }))).toEqual([]);
});

test('two versions of a package anywhere in the build are one finding', () => {
  const both = build(
    { [installed('entities', '7.0.1')]: 13 },
    { [installed('entities', '2.2.0')]: 40 },
  );
  expect(findings(both)).toEqual([
    { id: 'duplicate-package:entities', extraKb: 13, versions: ['2.2.0 40 KB', '7.0.1 13 KB'] },
  ]);
});

test('the size is a finding over the budget', () => {
  expect(findings(build({}), 0)).toEqual([]);
  expect(findings(build({}), -1)[0]).toMatchObject({ id: 'startup-size', budgetKb: -1 });
});
