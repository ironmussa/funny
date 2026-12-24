import { dlopen, FFIType } from 'bun:ffi';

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
  return trim ? trim(0) === 1 : false;
}
