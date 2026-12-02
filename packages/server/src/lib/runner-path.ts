/**
 * Paths that live on a RUNNER, not on this server. The runner may run another
 * operating system than the server (a Windows runner against a Linux server),
 * so the server's own `path.resolve` / `isAbsolute` would turn `C:\repo` into
 * `/app/C:\repo`, or `/home/me/repo` into `C:\home\me\repo`. These helpers read
 * the path in the flavor it is written in instead.
 */
import { posix, win32 } from 'node:path';

/** A drive-letter (`C:\`, `C:/`) or UNC (`\\server\share`) path. */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/;

/**
 * The runner path, normalized in its own flavor, or `null` when it is not
 * absolute in either. `..` segments are resolved lexically, as `resolve` did.
 */
export function normalizeRunnerPath(path: string): string | null {
  if (WINDOWS_ABSOLUTE.test(path)) return win32.resolve(path);
  if (posix.isAbsolute(path)) return posix.resolve(path);
  return null;
}
