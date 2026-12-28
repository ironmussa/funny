import { dlopen, FFIType } from 'bun:ffi';

import { timeSyncCall } from '@funny/shared/lib/slow-sync-call';

/**
 * Hands freed native memory back to the system (glibc `malloc_trim(0)`).
 *
 * Native git (gitoxide, Rust) allocates with glibc's malloc from the libuv
 * worker threads, and glibc keeps a separate arena per thread that it does not
 * return when the memory is freed: a runner held ~240 MB of such arenas after
 * looking at a few large repositories, and anonymous memory only grew. A trim
 * after the idle repositories are released took a test process from 145 MB to
 * 60 MB. Linux with glibc only; elsewhere (macOS, Windows, musl) it does
 * nothing.
 */

/** `M_MMAP_THRESHOLD` of glibc's `mallopt`. */
const M_MMAP_THRESHOLD = -3;
/** glibc's own starting value, kept from moving. */
const MMAP_THRESHOLD_BYTES = 128 * 1024;

/**
 * Keeps large native allocations out of glibc's arenas, so freeing one gives
 * its memory back at once.
 *
 * By default glibc raises its threshold to the largest block freed so far (up
 * to 32 MB): after the first large buffer, git's object buffers come from the
 * arena of the thread that asks. Native git runs on many threads, and each
 * arena keeps what the small blocks left between them pin, which a trim cannot
 * release: a runner held 254 MB in 136 arenas. A fixed threshold took the same
 * git load from 264 MB to 33 MB at the same speed. Fewer arenas
 * (`M_ARENA_MAX`) also helped, but made the threads wait for each other.
 *
 * For this process only (an environment variable would reach the agents too).
 * True when glibc took it.
 */
export function keepLargeBlocksOutOfArenas(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const libc = dlopen('libc.so.6', {
      mallopt: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    return libc.symbols.mallopt(M_MMAP_THRESHOLD, MMAP_THRESHOLD_BYTES) === 1;
  } catch {
    // No glibc (musl), or no mallopt: its allocator has no such threshold.
    return false;
  }
}

type Trim = (pad: number) => number;

let trim: Trim | null | undefined;

function loadTrim(): Trim | null {
  if (process.platform !== 'linux') return null;
  try {
    const libc = dlopen('libc.so.6', {
      malloc_trim: { args: [FFIType.u64], returns: FFIType.i32 },
    });
    return (pad) => libc.symbols.malloc_trim(pad);
  } catch {
    // No glibc (musl), or no malloc_trim: nothing to trim.
    return null;
  }
}

/** Returns freed native heap memory to the system; true when glibc released some. */
export function trimNativeHeap(): boolean {
  if (trim === undefined) trim = loadTrim();
  const release = trim;
  if (!release) return false;
  return timeSyncCall('malloc_trim', () => release(0) === 1);
}
