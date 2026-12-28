import { expect, test } from 'bun:test';
import { tmpdir } from 'os';

import { execute, gitNetwork, gitRead, gitWrite } from '../git/process.js';
import { startWorkingIn, workIn, workingFolders } from '../git/working-folders.js';

const cwd = tmpdir();

test('a folder is noted until all its work ended, failed work included', async () => {
  const end = startWorkingIn(cwd);
  await workIn(cwd, async () => {
    throw new Error('failed');
  }).catch(() => undefined);
  expect(workingFolders()).toEqual([cwd]);
  end();
  end();
  expect(workingFolders()).toEqual([]);
});

test('commands and git writes are noted while they run, reads and fetches are not', async () => {
  const during = async (run: () => Promise<unknown>) => {
    const running = run().catch(() => undefined);
    // Past the queue: the pools start what waits in microtasks.
    await Bun.sleep(0);
    const folders = workingFolders();
    await running;
    return folders;
  };
  const sleep = ['-c', 'alias.nap=!sleep 0.3', 'nap'];
  expect(await during(() => execute('sleep', ['0.3'], { cwd }))).toEqual([cwd]);
  expect(await during(() => gitWrite(sleep, { cwd }))).toEqual([cwd]);
  expect(await during(() => gitNetwork(sleep, { cwd }))).toEqual([cwd]);
  expect(await during(() => gitRead(sleep, { cwd }))).toEqual([]);
  expect(await during(() => gitNetwork(['fetch', 'nowhere'], { cwd }))).toEqual([]);
  expect(workingFolders()).toEqual([]);
});
