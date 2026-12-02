// Regression: a check card whose progress file was cleaned up re-read it every
// second forever (404 after 404) instead of stopping and showing its summary.
import { describe, expect, test } from 'bun:test';

import {
  keepPollingProgress,
  MAX_MISSING_READS,
  type ProgressRead,
} from '@/hooks/use-progress-file';

const read = (overrides: Partial<ProgressRead>): ProgressRead => ({
  parsed: false,
  running: false,
  missing: false,
  missingReads: 0,
  hasSnapshot: false,
  ...overrides,
});

describe('keepPollingProgress', () => {
  test('follows a running run and stops when it finishes', () => {
    expect(keepPollingProgress(read({ parsed: true, running: true, hasSnapshot: true }))).toBe(
      true,
    );
    expect(keepPollingProgress(read({ parsed: true, running: false, hasSnapshot: true }))).toBe(
      false,
    );
  });

  test('stops once a file it has read is gone', () => {
    expect(keepPollingProgress(read({ missing: true, missingReads: 1, hasSnapshot: true }))).toBe(
      false,
    );
  });

  test('waits a little for a file that was announced before its first write', () => {
    expect(keepPollingProgress(read({ missing: true, missingReads: 1 }))).toBe(true);
    expect(keepPollingProgress(read({ missing: true, missingReads: MAX_MISSING_READS - 1 }))).toBe(
      true,
    );
  });

  test('gives up on a file that never shows up', () => {
    expect(keepPollingProgress(read({ missing: true, missingReads: MAX_MISSING_READS }))).toBe(
      false,
    );
  });

  test('keeps retrying when the runner is briefly unreachable', () => {
    expect(keepPollingProgress(read({}))).toBe(true);
    expect(keepPollingProgress(read({ hasSnapshot: true }))).toBe(true);
  });
});
