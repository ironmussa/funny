import { heapStats } from 'bun:jsc';
import { writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { log } from '../lib/logger.js';
import { ensurePrivateDirectory } from '../lib/private-directory.js';

/**
 * On-demand heap diagnostics for the runner: `kill -USR2 <runner pid>` writes
 * the heap's object counts by type (JSON) and a V8-format heap snapshot (open
 * it in Chrome DevTools > Memory) to `<tmpdir>/funny-heap-<uid>/`.
 *
 * A snapshot holds everything in the runner's memory, secrets included
 * (GitHub tokens, provider keys, project secrets): the directory is 0700, the
 * files 0600, only their paths are logged, and nothing is sent anywhere.
 */

const TOP_TYPES = 40;

export interface HeapDump {
  statsPath: string;
  snapshotPath: string;
}

function heapDirectory(): string {
  const dir = join(tmpdir(), `funny-heap-${userInfo().uid}`);
  const ready = ensurePrivateDirectory(dir);
  if (ready.isErr()) throw new Error(ready.error);
  return dir;
}

/** Writes the stats and the snapshot of this process's heap; returns their paths. */
export function writeHeapDump(): HeapDump {
  Bun.gc(true);
  const stats = heapStats();
  const topTypes = Object.entries(stats.objectTypeCounts)
    .sort(([, a], [, b]) => b - a)
    .slice(0, TOP_TYPES);
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const base = join(heapDirectory(), `runner-${process.pid}-${stamp}`);
  const statsPath = `${base}.json`;
  const snapshotPath = `${base}.heapsnapshot`;
  const summary = {
    pid: process.pid,
    uptimeSeconds: Math.round(process.uptime()),
    memoryUsage: process.memoryUsage(),
    heapSize: stats.heapSize,
    heapCapacity: stats.heapCapacity,
    extraMemorySize: stats.extraMemorySize,
    objectCount: stats.objectCount,
    protectedObjectCount: stats.protectedObjectCount,
    topTypes: Object.fromEntries(topTypes),
  };
  writeFileSync(statsPath, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(snapshotPath, Bun.generateHeapSnapshot('v8'), { mode: 0o600 });
  return { statsPath, snapshotPath };
}

/** Writes a heap dump on SIGUSR2 (POSIX only). */
export function installHeapDiagnostics(): void {
  if (process.platform === 'win32') return;
  process.on('SIGUSR2', () => {
    try {
      const dump = writeHeapDump();
      log.info('Heap dump written', { namespace: 'heap', ...dump });
    } catch (error) {
      log.error('Heap dump failed', { namespace: 'heap', error: String(error) });
    }
  });
}
