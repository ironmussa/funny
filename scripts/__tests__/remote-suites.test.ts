import { expect, test } from 'bun:test';

import { remoteSuites } from '../remote-suites';
import { discoverPackages } from '../run-tests';

test('nothing is remote without a key, or when it is turned off', () => {
  expect(remoteSuites({})).toBeUndefined();
  expect(remoteSuites({ INSTABOX_API_KEY: 'k', FUNNY_TEST_REMOTE: 'off' })).toBeUndefined();
});

test('only a heavy suite that runs whole is remote', () => {
  const remote = remoteSuites({ INSTABOX_API_KEY: 'k' })!;
  const packages = discoverPackages();
  const at = (dir: string) => packages.find((pkg) => pkg.dir === dir)!;
  expect(remote({ pkg: at('packages/server') })?.at(-1)).toBe('bun run --cwd packages/server test');
  expect(remote({ pkg: at('packages/server'), filter: "it's" })?.at(-1)).toBe(
    "bun run --cwd packages/server test -t 'it'\\''s'",
  );
  expect(remote({ pkg: at('packages/server'), testFiles: ['./a.test.ts'] })).toBeNull();
  expect(remote({ pkg: at('packages/workflows') })).toBeNull();
});
