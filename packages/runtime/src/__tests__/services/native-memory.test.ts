import { dlopen, FFIType } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';

import { keepLargeBlocksOutOfArenas, trimNativeHeap } from '../../services/native-memory.js';

describe('trimNativeHeap', () => {
  // What it frees depends on glibc's arenas, which a test cannot set up
  // reliably; it must only never fail where there is no glibc to call.
  test('never throws and answers a boolean, on every platform', () => {
    expect(typeof trimNativeHeap()).toBe('boolean');
    expect(typeof trimNativeHeap()).toBe('boolean');
  });
});

function glibcAllocator() {
  if (process.platform !== 'linux') return null;
  try {
    return dlopen('libc.so.6', {
      malloc: { args: [FFIType.u64], returns: FFIType.ptr },
      free: { args: [FFIType.ptr], returns: FFIType.void },
      malloc_usable_size: { args: [FFIType.ptr], returns: FFIType.u64 },
    }).symbols;
  } catch {
    return null;
  }
}

const libc = glibcAllocator();

describe('keepLargeBlocksOutOfArenas', () => {
  test.skipIf(!libc)('a large block has its own mapping, also after one was freed', () => {
    expect(keepLargeBlocksOutOfArenas()).toBe(true);
    // Without it, freeing the first block moves glibc's threshold above its
    // size, and the second one comes from an arena.
    for (let i = 0; i < 2; i++) {
      const block = libc!.malloc(1024 * 1024);
      // A block with its own mapping fills whole pages, less its 16-byte header.
      const usable = Number(libc!.malloc_usable_size(block));
      libc!.free(block);
      expect((usable + 16) % 4096).toBe(0);
    }
  });
});
