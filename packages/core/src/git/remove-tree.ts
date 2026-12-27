import { readdir, rmdir, unlink } from 'fs/promises';
import { join } from 'path';

import { internal, type DomainError } from '@funny/shared/errors';
import { Effect } from 'effect';
import { ResultAsync } from 'neverthrow';

/** Files deleted at once: enough for a `node_modules`, without filling the I/O pool. */
const DELETE_CONCURRENCY = 16;

/** The calls that delete something; a test replaces them to act as a slow or odd disk. */
export interface RemoveTreeFs {
  unlink: (path: string) => Promise<void>;
  rmdir: (path: string) => Promise<void>;
}

function errorCode(cause: unknown): string | undefined {
  return cause instanceof Error && 'code' in cause ? String(cause.code) : undefined;
}

/**
 * Deletes a folder and everything in it, trying each entry ONCE. A folder that
 * is already gone is a success; one that is not empty at the end is an error.
 *
 * Use it, not `rm({ recursive: true })`, for a folder a live process may still
 * use. On a FUSE disk (NTFS through ntfs-3g) deleting an open file renames it
 * to a new `.fuse_hidden…` in the same folder, and Bun's `rm` lists the folder
 * again until it is empty: it deletes that file forever, at a full core.
 */
export function removeTree(
  root: string,
  fs: RemoveTreeFs = { unlink, rmdir },
): ResultAsync<void, DomainError> {
  let firstFailure: { path: string; cause: unknown } | null = null;
  const attempt = (path: string, action: () => Promise<void>) =>
    Effect.promise(() =>
      action().catch((cause) => {
        if (errorCode(cause) !== 'ENOENT') firstFailure ??= { path, cause };
      }),
    );

  const program = Effect.gen(function* () {
    // Every folder is listed once, a parent before its children.
    const folders: string[][] = [[root]];
    for (let level = folders[0]; level.length > 0; level = folders[folders.length - 1]) {
      const children: string[] = [];
      const files: string[] = [];
      yield* Effect.forEach(
        level,
        (folder) =>
          attempt(folder, async () => {
            for (const entry of await readdir(folder, { withFileTypes: true })) {
              // A symbolic link to a folder is not a directory here: only the link goes.
              (entry.isDirectory() ? children : files).push(join(folder, entry.name));
            }
          }),
        { concurrency: DELETE_CONCURRENCY, discard: true },
      );
      yield* Effect.forEach(files, (file) => attempt(file, () => fs.unlink(file)), {
        concurrency: DELETE_CONCURRENCY,
        discard: true,
      });
      folders.push(children);
    }
    for (const level of folders.reverse()) {
      yield* Effect.forEach(level, (folder) => attempt(folder, () => fs.rmdir(folder)), {
        concurrency: DELETE_CONCURRENCY,
        discard: true,
      });
    }
  });

  return ResultAsync.fromPromise(
    Effect.runPromise(program).then(() => {
      if (!firstFailure) return;
      const { path, cause } = firstFailure;
      const inUse = errorCode(cause) === 'ENOTEMPTY' ? ' (a running process may still use it)' : '';
      throw new Error(`Could not remove ${path}${inUse}: ${String(cause)}`);
    }),
    (cause) => internal(cause instanceof Error ? cause.message : String(cause)),
  );
}
