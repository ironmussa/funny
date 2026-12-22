import { chmodSync, lstatSync, mkdirSync } from 'node:fs';

import { errorMessage } from '@funny/shared/errors';
import { err, ok, Result } from 'neverthrow';

const OTHERS_CAN_WRITE = 0o002;
const GROUP_AND_OTHERS = 0o077;

/** Why a folder that already exists cannot be trusted, or null. */
function untrustedReason(path: string): string | null {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return 'it is not a folder';
  // No uid on Windows, whose temp folder is the user's own.
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  if (stat.uid !== uid) return 'it belongs to another user';
  if (stat.mode & OTHERS_CAN_WRITE) return 'every user of this computer can write to it';
  if (stat.mode & GROUP_AND_OTHERS) chmodSync(path, 0o700);
  return null;
}

/**
 * Create a folder of a predictable name under the shared temp folder, or take
 * the one that is there, only when it is this user's own: another user can
 * create the name first, as a folder they control or as a link.
 */
export function ensurePrivateDirectory(path: string): Result<string, string> {
  return Result.fromThrowable(
    () => {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      return untrustedReason(path);
    },
    (error) => `Cannot use the folder ${path}: ${errorMessage(error)}`,
  )().andThen((reason) =>
    reason ? err(`Refusing to use the folder ${path}: ${reason}. Remove it.`) : ok(path),
  );
}
