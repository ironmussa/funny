/** Where a write into a checkout really lands. */

import { lstatSync, realpathSync } from 'fs';
import { basename, dirname, join, resolve, sep } from 'path';

import { badRequest, type DomainError } from '@funny/shared/errors';
import { err, ok, Result } from 'neverthrow';

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The real path of `path`, of which the last folders may not exist yet. Throws on a dangling link. */
function realTarget(path: string): string {
  const missing: string[] = [];
  let existing = path;
  while (!exists(existing) && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync(existing), ...missing);
}

/**
 * The real path a write to `path` (absolute, or relative to `checkout`) lands
 * on, or an error when that is not inside the checkout: a branch can track a
 * link, at the file or at any folder above it, that leads anywhere. Call it
 * before creating folders, and write to the path it returns.
 */
export function resolveInCheckout(checkout: string, path: string): Result<string, DomainError> {
  return Result.fromThrowable(
    () => ({ root: realTarget(resolve(checkout)), target: realTarget(resolve(checkout, path)) }),
    () => badRequest(`${path} is a link to a path that does not exist`),
  )().andThen(({ root, target }) =>
    target.startsWith(root.endsWith(sep) ? root : root + sep)
      ? ok(target)
      : err(badRequest(`${path} leads outside the checkout`)),
  );
}
