import { heapStats } from 'bun:jsc';
import { readFile } from 'node:fs/promises';

import {
  cachedNativeRepositoryCount,
  nativeRepositoryMonitorCount,
  releaseIdleNativeRepositories,
} from '@funny/core/git';
import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { metric } from '../lib/telemetry.js';
import { keepLargeBlocksOutOfArenas, trimNativeHeap } from './native-memory.js';
import { shutdownManager } from './shutdown-manager.js';
import { projectIndexCount } from './symbol-index-service.js';

/**
 * The runner's memory, sent to Abbacchio as `runner.memory.*` gauges, the
 * release of native git repositories nobody uses any more (their mapped pack
 * files stayed resident: 4 GB for one large repository) and of the native heap
 * memory they freed (`native-memory.ts`).
 *
 * Every minute: RSS split into anonymous memory (the JS heap and native
 * allocations, which only swap can take back) and file pages (mapped files,
 * which the kernel can drop), the bytes of mapped git packs, the JS heap, and
 * the cached repository and symbol index counts. Every 5 minutes: the most
 * numerous object types of the JS heap, to see what grows. `kill -USR2`
 * (heap-diagnostics.ts) gives the full snapshot.
 */

const SAMPLE_MS = 60_000;
const HEAP_TYPES_EVERY = 5;
const TOP_HEAP_TYPES = 15;

export interface MemoryRollup {
  rssBytes: number;
  anonBytes: number;
  fileBytes: number;
}

/** Parses /proc/<pid>/smaps_rollup (kB values) into bytes. */
export function parseSmapsRollup(text: string): MemoryRollup {
  const kb = (field: string) => {
    const match = new RegExp(`^${field}:\\s+(\\d+) kB`, 'm').exec(text);
    return match ? Number(match[1]) * 1024 : 0;
  };
  return { rssBytes: kb('Rss'), anonBytes: kb('Anonymous'), fileBytes: kb('Pss_File') };
}

const GIT_OBJECT_FILE = /\/\.git\/(?:.*\/)?objects\/pack\/[^/]+$/;

/** Resident bytes of mapped git pack files (packs, indexes, multi-pack-index) in /proc/<pid>/smaps. */
export function gitPackBytesFromSmaps(text: string): number {
  let total = 0;
  let inPack = false;
  for (const line of text.split('\n')) {
    if (/^[0-9a-f]+-[0-9a-f]+ /.test(line)) {
      const path = line.split(/\s+/).slice(5).join(' ');
      inPack = GIT_OBJECT_FILE.test(path);
    } else if (inPack && line.startsWith('Rss:')) {
      total += Number(/(\d+) kB/.exec(line)?.[1] ?? 0) * 1024;
    }
  }
  return total;
}

/** `pid` tells two runners apart: their points mixed together look like a leak, or hide one. */
function gauge(name: string, value: number, unit = 'By', attributes?: Record<string, string>) {
  metric(`runner.memory.${name}`, value, {
    type: 'gauge',
    unit,
    attributes: { ...attributes, pid: process.pid },
  });
}

async function readProc(file: string): Promise<string | null> {
  try {
    return await readFile(`/proc/self/${file}`, 'utf8');
  } catch {
    return null;
  }
}

async function sampleProcessMemory(): Promise<void> {
  const usage = process.memoryUsage();
  const rollupText = await readProc('smaps_rollup');
  const rollup = rollupText ? parseSmapsRollup(rollupText) : null;
  gauge('rss_bytes', rollup?.rssBytes ?? usage.rss);
  if (rollup) {
    gauge('anon_bytes', rollup.anonBytes);
    gauge('file_bytes', rollup.fileBytes);
  }
  gauge('heap_used_bytes', usage.heapUsed);
  gauge('heap_total_bytes', usage.heapTotal);
  gauge('external_bytes', usage.external);
  gauge('symbol_indexes', projectIndexCount(), '{index}');
}

async function sampleNativeGit(): Promise<void> {
  const released = releaseIdleNativeRepositories();
  const smaps = await readProc('smaps');
  if (smaps) gauge('git_pack_bytes', gitPackBytesFromSmaps(smaps));
  gauge('native_git_repositories', cachedNativeRepositoryCount(), '{repository}');
  gauge('native_git_monitors', nativeRepositoryMonitorCount(), '{monitor}');
  if (released > 0) gauge('native_git_released', released, '{repository}');
}

function sampleHeapTypes(): void {
  const stats = heapStats();
  gauge('heap_objects', stats.objectCount, '{object}');
  const top = Object.entries(stats.objectTypeCounts)
    .sort(([, a], [, b]) => b - a)
    .slice(0, TOP_HEAP_TYPES);
  for (const [type, count] of top) gauge('heap_objects_by_type', count, '{object}', { type });
}

let sampleCount = 0;

async function sample(): Promise<void> {
  await sampleNativeGit();
  // After the idle repositories are released, so what they held goes back too.
  if (trimNativeHeap()) gauge('native_heap_trimmed', 1, '{trim}');
  await sampleProcessMemory();
  if (sampleCount % HEAP_TYPES_EVERY === 0) sampleHeapTypes();
  sampleCount++;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Bounds the native heap and starts the minute sampler (once per process). */
export function startMemoryMonitor(): void {
  if (timer) return;
  keepLargeBlocksOutOfArenas();
  const run = () =>
    sample().catch((error) => {
      log.warn('Memory sample failed', { namespace: 'memory', error: errorMessage(error) });
    });
  void run();
  timer = setInterval(run, SAMPLE_MS);
  timer.unref?.();
}

function stopMemoryMonitor(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

shutdownManager.register('memory-monitor', () => stopMemoryMonitor());
