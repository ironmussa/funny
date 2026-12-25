import type { DomainError } from '@funny/shared/errors';

/** The runner's refusal for a thread whose worktree no longer exists. */
export function isWorktreeMissing(error: DomainError): boolean {
  // The API client keeps the server's `code` on the error object it rejects with.
  return 'code' in error && error.code === 'worktree-missing';
}

/**
 * The runner's refusal for a project whose folder was moved or deleted. It sends
 * no code, so its message is matched: `requireWorkingDirectory` in
 * `packages/runtime/src/utils/working-directory.ts`.
 */
const PROJECT_FOLDER_MISSING = /^The project folder ".*" could not be found\./s;

/**
 * True for a failed diff load that says the thread, its worktree or its project
 * folder is gone. The review pane tells the user; it is not a fault of the code.
 */
export function isExpectedDiffLoadError(error: DomainError): boolean {
  if (isWorktreeMissing(error)) return true;
  if (error.type === 'NOT_FOUND') return error.message === 'Thread not found';
  return error.type === 'BAD_REQUEST' && PROJECT_FOLDER_MISSING.test(error.message);
}
