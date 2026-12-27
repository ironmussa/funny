import { expect, mock, test } from 'bun:test';

// Its own file: the cached download is module state, and the other xterm tests load the module too.
let failing = true;
mock.module('@xterm/addon-search', () => ({
  get SearchAddon() {
    if (failing) throw new TypeError('Failed to fetch dynamically imported module: /search.js');
    return Map;
  },
}));

const { getXtermModules } = await import('@/components/terminal/xterm-utils');

test('a failed xterm download is not kept: the next terminal asks again', async () => {
  await expect(getXtermModules()).rejects.toThrow('Failed to fetch');
  failing = false;
  const modules = await getXtermModules();
  expect(modules.SearchAddon).toBeFunction();
  // A download that worked is shared.
  expect(getXtermModules()).toBe(getXtermModules());
});
