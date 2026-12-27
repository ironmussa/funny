/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: core
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: RuntimeServiceProvider
 *
 * Where a command an agent asked for runs: its thread's directory, never the
 * runner's own. A command started in the runner's directory runs funny's
 * scripts instead of the project's (`npm run dev` there starts a second runner).
 */
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { err, ok, type Result } from 'neverthrow';

import { getServices } from './service-registry.js';
import { resolveThreadCwd } from './thread-context.js';

/** The thread's working directory (its worktree, project or scratch dir). */
export async function threadCwd(
  threadId: string,
): Promise<{ cwd: string; projectPath: string | null } | null> {
  const thread = await getServices().threads.getThread(threadId);
  if (!thread) return null;
  const project = thread.projectId
    ? await getServices().projects.getProject(thread.projectId)
    : null;
  const cwd = resolveThreadCwd(thread, project ? { path: project.path } : null);
  return cwd.isOk() ? { cwd: cwd.value, projectPath: project?.path ?? null } : null;
}

/**
 * The directory of a thread's command: `requested` when it is absolute, else
 * taken from the thread's directory, which is also the default. An error when
 * there is no such directory.
 */
export async function commandCwd(
  threadId: string,
  requested: string | undefined,
): Promise<Result<string, string>> {
  let cwd = requested;
  if (!cwd || !isAbsolute(cwd)) {
    const where = await threadCwd(threadId);
    if (!where) return err('Could not resolve the thread working directory.');
    cwd = resolve(where.cwd, cwd ?? '');
  }
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    return err(`The working directory does not exist: ${cwd}.`);
  }
  return ok(cwd);
}
