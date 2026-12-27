// Without the native monitor nothing follows a project's git state. That is
// said once per project, and a project is followed as soon as it can be.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'child_process';
import { mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import { getNativeGit, nativeRepositoryMonitorCount } from '@funny/core/git';

import { log } from '../../lib/logger.js';
import { startWatching, stopWatching } from '../../services/git-watcher-service.js';

const native = getNativeGit();
const REPO = resolve(tmpdir(), 'runtime-git-watcher-unavailable-' + Date.now());

describe.skipIf(!native?.monitorRepository)('git watcher without the native monitor', () => {
  const monitor = native?.monitorRepository;
  const monitorAsync = native?.monitorRepositoryAsync;

  beforeAll(() => {
    mkdirSync(REPO, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'master'], { cwd: REPO });
  });
  afterEach(() => {
    native!.monitorRepository = monitor;
    native!.monitorRepositoryAsync = monitorAsync;
  });
  afterAll(() => rmSync(REPO, { recursive: true, force: true }));

  test('it warns once, and follows the project once a monitor is available', async () => {
    const before = nativeRepositoryMonitorCount();
    const warn = spyOn(log, 'warn').mockImplementation(() => log);
    try {
      native!.monitorRepository = undefined;
      native!.monitorRepositoryAsync = undefined;
      await startWatching('p-unavailable', REPO, 't1', 'u1', null);
      await startWatching('p-unavailable', REPO, 't2', 'u1', null);
      expect(warn).toHaveBeenCalledTimes(1);

      native!.monitorRepository = monitor;
      native!.monitorRepositoryAsync = monitorAsync;
      await startWatching('p-unavailable', REPO, 't1', 'u1', null);
      expect(nativeRepositoryMonitorCount()).toBe(before + 1);
    } finally {
      warn.mockRestore();
      stopWatching('p-unavailable', 't1');
    }
    expect(nativeRepositoryMonitorCount()).toBe(before);
  });
});
