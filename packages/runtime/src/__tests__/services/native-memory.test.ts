import { describe, expect, test } from 'bun:test';

import { trimNativeHeap } from '../../services/native-memory.js';
import { slowOperationsOf } from '../helpers/slow-operations.js';

describe('trimNativeHeap', () => {
  // What it frees depends on glibc's arenas, which a test cannot set up
  // reliably; it must only never fail where there is no glibc to call.
  test('never throws and answers a boolean, on every platform', () => {
    expect(typeof trimNativeHeap()).toBe('boolean');
    expect(typeof trimNativeHeap()).toBe('boolean');
  });

  // Only glibc has a trim to measure.
  test.skipIf(process.platform !== 'linux')('a slow trim is reported under its own name', () => {
    expect(slowOperationsOf(() => trimNativeHeap())).toEqual(['malloc_trim']);
  });
});

/**
 * Prints whether each of two 1 MB blocks got its own mapping. It runs in its
 * own process: glibc first uses a free hole large enough for the block, and the
 * test process has such holes, depending on which tests ran in it before.
 */
const PROBE = `
import { dlopen, FFIType } from 'bun:ffi';
import { keepLargeBlocksOutOfArenas } from ${JSON.stringify(
  Bun.resolveSync('../../services/native-memory.ts', import.meta.dir),
)};
let libc;
try {
  libc = dlopen('libc.so.6', {
    malloc: { args: [FFIType.u64], returns: FFIType.ptr },
    free: { args: [FFIType.ptr], returns: FFIType.void },
    malloc_usable_size: { args: [FFIType.ptr], returns: FFIType.u64 },
  }).symbols;
} catch {
  console.log('no glibc');
  process.exit(0);
}
const kept = keepLargeBlocksOutOfArenas();
const ownMapping = [0, 1].map(() => {
  const block = libc.malloc(1024 * 1024);
  // A mapping has whole pages, so the block's header costs it most of one more;
  // an arena gives a few bytes extra. How many exactly depends on glibc's
  // version (2.39 leaves 4080 of the page, 2.43 leaves 4072).
  const extra = Number(libc.malloc_usable_size(block)) - 1024 * 1024;
  libc.free(block);
  return extra > 2048;
});
console.log(JSON.stringify({ kept, ownMapping }));
`;

describe('keepLargeBlocksOutOfArenas', () => {
  // Without it, freeing the first block moves glibc's threshold above its
  // size, and the second one comes from an arena.
  test.skipIf(process.platform !== 'linux')(
    'a large block has its own mapping, also after one was freed',
    () => {
      const probe = Bun.spawnSync([process.execPath, '-e', PROBE]);
      expect(probe.stderr.toString()).toBe('');
      const answer = probe.stdout.toString().trim();
      if (answer === 'no glibc') return;
      expect(JSON.parse(answer)).toEqual({ kept: true, ownMapping: [true, true] });
    },
  );
});
