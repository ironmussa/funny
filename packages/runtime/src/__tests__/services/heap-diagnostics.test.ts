import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

import { writeHeapDump } from '../../services/heap-diagnostics.js';

describe.skipIf(process.platform === 'win32')('writeHeapDump', () => {
  test('writes the object counts and a V8 snapshot only its owner can read', () => {
    const dump = writeHeapDump();
    try {
      const stats = JSON.parse(readFileSync(dump.statsPath, 'utf8'));
      expect(stats.pid).toBe(process.pid);
      expect(Object.keys(stats.topTypes).length).toBeGreaterThan(0);
      expect(JSON.parse(readFileSync(dump.snapshotPath, 'utf8')).snapshot).toBeDefined();
      expect(statSync(dump.statsPath).mode & 0o777).toBe(0o600);
      expect(statSync(dump.snapshotPath).mode & 0o777).toBe(0o600);
      expect(statSync(dirname(dump.statsPath)).mode & 0o777).toBe(0o700);
    } finally {
      rmSync(dump.statsPath, { force: true });
      rmSync(dump.snapshotPath, { force: true });
    }
  });
});
