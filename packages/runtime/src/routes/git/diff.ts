/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { existsSync, lstatSync } from 'fs';
import { join } from 'path';

import {
  getDiff,
  getDiffSummary,
  getSingleFileDiff,
  getFullContextFileDiff,
  resolveBranchWorktreePath,
  resolveRepoRelativePath,
} from '@funny/core/git';
import type { GitCheckoutChange } from '@funny/shared';
import { badRequest, notFound, type DomainError } from '@funny/shared/errors';
import { Hono, type Context } from 'hono';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';

import type { TelemetryAttributes } from '../../lib/telemetry.js';
import { requestSpan } from '../../middleware/tracing.js';
import * as tm from '../../services/thread-manager.js';
import { wsBroker } from '../../services/ws-broker.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { changedCheckouts, changedProjectFolder } from '../../utils/git-status-helpers.js';
import { resultToResponse } from '../../utils/result-response.js';
import { parseQuery, queryBoolean } from '../../validation/request.js';
import { onBothCheckouts, traced } from './checkout-route.js';
import {
  requireGitWorkingTree,
  requireProjectCwdFromContext,
  requireSteerableThreadCwdFromContext,
} from './helpers.js';

export const diffRoutes = new Hono<HonoEnv>();

const stagedQuerySchema = z.object({ staged: queryBoolean });

const notAFileLimit = { error: 'maxFiles must be a non-negative integer' };

/** `maxFiles=` limits the listed files; `0`, an empty value or none lists them all. */
const diffSummaryQuerySchema = z.object({
  maxFiles: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number(notAFileLimit).int(notAFileLimit).min(0, notAFileLimit).optional(),
  ),
});

/** Hint the client that a diff summary it was served stale has changed. */
function emitDiffChanged(
  userId: string,
  projectId: string,
  threadId: string,
  checkouts: GitCheckoutChange[],
): void {
  wsBroker.emitToUser(userId, {
    type: 'git:refs-updated',
    threadId,
    data: { projectId, changed: ['diff'], checkouts },
  });
}

/**
 * Validate a cwd-relative path from the query string (submodule dir or file):
 * no absolute path outside `cwd`, no `..`, and no symlink escaping `cwd`.
 */
function requireContainedPath(cwd: string, rawPath: string): Result<string, DomainError> {
  const safePath = resolveRepoRelativePath(cwd, rawPath);
  return safePath.isOk() ? ok(safePath.value) : err(invalidPath(rawPath, safePath.error));
}

/** A 400 that says why the path was refused, so a refusal can be diagnosed from its log. */
function invalidPath(rawPath: string, cause: DomainError): DomainError {
  return badRequest(`Invalid path: ${rawPath} (${cause.message})`);
}

/** Resolves the request's working directory plus the span attributes naming it. */
type DiffScope = (
  c: Context<HonoEnv>,
) => Promise<{ cwd: Result<string, DomainError>; attrs: TelemetryAttributes }>;

const projectScope: DiffScope = async (c) => ({
  cwd: await requireProjectCwdFromContext(c),
  attrs: { projectId: c.req.param('projectId') },
});

// Steer sharees reach the thread variants (thread-sharing-steer).
const threadScope: DiffScope = async (c) => ({
  cwd: await requireSteerableThreadCwdFromContext(c),
  attrs: { threadId: c.req.param('threadId') },
});

/** Contained, existing nested repo under `cwd` (submodule / nested clone). */
function requireSubmoduleCwd(cwd: string, relPath: string): Result<string, DomainError> {
  return requireContainedPath(cwd, relPath).andThen((rel) => {
    const submoduleCwd = join(cwd, rel);
    return existsSync(submoduleCwd) && existsSync(join(submoduleCwd, '.git'))
      ? ok(submoduleCwd)
      : err(badRequest(`Not a git repository: ${relPath}`));
  });
}

function isSymbolicLinkPath(absPath: string): boolean {
  try {
    return lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Validate a cwd-relative path for single-file diff: allows a symlink whose
 * parent directories are contained in `cwd` (diffed as its link target without
 * following it), while rejecting any non-symlink path escaping `cwd`.
 */
function requireContainedDiffPath(cwd: string, rawPath: string): Result<string, DomainError> {
  const safePath = resolveRepoRelativePath(cwd, rawPath);
  if (safePath.isOk()) return ok(safePath.value);
  const linkPath = resolveRepoRelativePath(cwd, rawPath, { followFinalSymlink: false });
  if (linkPath.isOk() && isSymbolicLinkPath(join(cwd, linkPath.value))) {
    return ok(linkPath.value);
  }
  return err(invalidPath(rawPath, safePath.error));
}

/**
 * Single-file diff. Security (H5): `?path=` is confined to `cwd` (no absolute
 * path outside it, no `..`, no symlink escape) BEFORE it reaches the native
 * reader or `diff --no-index`, which would otherwise read any file on the
 * host. Thread variants are reachable by steer sharees, so this is load-bearing.
 */
async function respondFileDiff(
  c: Context<HonoEnv>,
  cwd: string,
  rawPath: string,
  spanName: string,
  spanAttrs: TelemetryAttributes,
) {
  const safePath = requireContainedDiffPath(cwd, rawPath);
  if (safePath.isErr()) return resultToResponse(c, safePath);
  const filePath = safePath.value;
  // Missing or unknown means the unstaged diff, never an error.
  const staged = parseQuery(c, stagedQuerySchema)
    .map((query) => query.staged)
    .unwrapOr(false);
  const fullContext = c.req.query('context') === 'full';
  const span = requestSpan(c, spanName, { ...spanAttrs, path: filePath, fullContext });
  const result = fullContext
    ? await getFullContextFileDiff(cwd, filePath, staged)
    : await getSingleFileDiff(cwd, filePath, staged);
  span.end(result.isOk() ? 'ok' : 'error', result.isErr() ? result.error.message : undefined);
  if (result.isErr()) return resultToResponse(c, result);
  return c.json({ diff: result.value });
}

/** Error response when `cwd` is missing or not a git working tree; null when it is one. */
async function rejectNonWorkTree(c: Context<HonoEnv>, cwd: string) {
  if (!existsSync(cwd)) {
    return resultToResponse(c, err(badRequest(`Working directory does not exist: ${cwd}`)));
  }
  const workTreeResult = await requireGitWorkingTree(cwd);
  return workTreeResult.isErr() ? resultToResponse(c, workTreeResult) : null;
}

async function respondSummary(
  c: Context<HonoEnv>,
  spanName: string,
  spanAttrs: TelemetryAttributes,
  run: () => ReturnType<typeof getDiffSummary>,
) {
  const span = requestSpan(c, spanName, spanAttrs);
  const result = await run();
  span.end(result.isOk() ? 'ok' : 'error', result.isErr() ? result.error.message : undefined);
  if (result.isErr()) return resultToResponse(c, result);
  return c.json(result.value);
}

/** GET .../diff/summary?exclude=&maxFiles= — file list of a working tree, without diff content. */
async function respondDiffSummary(
  c: Context<HonoEnv>,
  cwd: string,
  spanAttrs: TelemetryAttributes,
  onChanged: () => void,
) {
  const query = parseQuery(c, diffSummaryQuerySchema);
  if (query.isErr()) return resultToResponse(c, query);
  const { maxFiles } = query.value;
  const notWorkTree = await rejectNonWorkTree(c, cwd);
  if (notWorkTree) return notWorkTree;
  const excludeRaw = c.req.query('exclude');
  const excludePatterns = excludeRaw
    ? excludeRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  return respondSummary(c, 'git.diff_summary', spanAttrs, () =>
    // May serve the last summary while a newer one is computed; `onChanged`
    // tells the client to refetch when the newer one differs.
    getDiffSummary(cwd, { excludePatterns, maxFiles, onChanged }),
  );
}

/** GET .../diff/file?path= */
function fileDiffHandler(scope: DiffScope) {
  return async (c: Context<HonoEnv>) => {
    const { cwd, attrs } = await scope(c);
    if (cwd.isErr()) return resultToResponse(c, cwd);
    const filePath = c.req.query('path');
    if (!filePath) {
      return resultToResponse(c, err(badRequest('Missing required query parameter: path')));
    }
    return respondFileDiff(c, cwd.value, filePath, 'git.diff_file', attrs);
  };
}

/** GET .../diff/submodule?path= — diff summary inside a nested repo. */
function submoduleSummaryHandler(scope: DiffScope) {
  return async (c: Context<HonoEnv>) => {
    const { cwd, attrs } = await scope(c);
    if (cwd.isErr()) return resultToResponse(c, cwd);
    const relPath = c.req.query('path');
    if (!relPath) {
      return resultToResponse(c, err(badRequest('Missing required query parameter: path')));
    }
    const submoduleCwd = requireSubmoduleCwd(cwd.value, relPath);
    if (submoduleCwd.isErr()) return resultToResponse(c, submoduleCwd);
    return respondSummary(c, 'git.diff_submodule', { ...attrs, path: relPath }, () =>
      getDiffSummary(submoduleCwd.value),
    );
  };
}

/**
 * GET .../diff/submodule/file?submodule=&path= — single-file diff scoped
 * *inside* a submodule; `submodule` is relative to the cwd, `path` to the
 * submodule.
 */
function submoduleFileHandler(scope: DiffScope) {
  return async (c: Context<HonoEnv>) => {
    const { cwd, attrs } = await scope(c);
    if (cwd.isErr()) return resultToResponse(c, cwd);
    const submodulePath = c.req.query('submodule');
    const filePath = c.req.query('path');
    if (!submodulePath || !filePath) {
      return resultToResponse(
        c,
        err(badRequest('Missing required query parameters: submodule, path')),
      );
    }
    const submoduleCwd = requireSubmoduleCwd(cwd.value, submodulePath);
    if (submoduleCwd.isErr()) return resultToResponse(c, submoduleCwd);
    return respondFileDiff(c, submoduleCwd.value, filePath, 'git.diff_submodule_file', {
      ...attrs,
      submodule: submodulePath,
    });
  };
}

// GET /api/git/project/:projectId/diff/summary
diffRoutes.get('/project/:projectId/diff/summary', async (c) => {
  const userId = c.get('userId');
  const cwdResult = await requireProjectCwdFromContext(c);
  if (cwdResult.isErr()) return resultToResponse(c, cwdResult);
  const projectId = c.req.param('projectId');
  return respondDiffSummary(c, cwdResult.value, { projectId }, () =>
    emitDiffChanged(userId, projectId, '', changedProjectFolder(projectId, 'files')),
  );
});

// GET /api/git/project/:projectId/diff/submodule
diffRoutes.get('/project/:projectId/diff/submodule', submoduleSummaryHandler(projectScope));

// GET /api/git/project/:projectId/diff/submodule/file
// Returns a single-file diff scoped *inside* a submodule / nested git repo.
// `submodule` = path of the submodule relative to the project; `path` = file
// path relative to the submodule.
diffRoutes.get('/project/:projectId/diff/submodule/file', submoduleFileHandler(projectScope));

// GET /api/git/project/:projectId/diff/file
diffRoutes.get('/project/:projectId/diff/file', fileDiffHandler(projectScope));

// GET /api/git/:threadId/diff/summary
diffRoutes.get('/:threadId/diff/summary', async (c) => {
  const userId = c.get('userId');
  const cwdResult = await requireSteerableThreadCwdFromContext(c);
  if (cwdResult.isErr()) return resultToResponse(c, cwdResult);
  const threadId = c.req.param('threadId');
  return respondDiffSummary(c, cwdResult.value, { threadId }, () => {
    // Resolved only when a change is reported, not on every request.
    void (async () => {
      const thread = await tm.getThread(threadId);
      if (!thread) return;
      emitDiffChanged(userId, thread.projectId, threadId, changedCheckouts(thread, 'files'));
    })();
  });
});

// GET /api/git/:threadId/diff/submodule
// Returns a diff summary for the inside of a submodule / nested git repo,
// scoped by the submodule's path relative to the thread cwd.
diffRoutes.get('/:threadId/diff/submodule', submoduleSummaryHandler(threadScope));

// GET /api/git/:threadId/diff/submodule/file
// Single-file diff scoped *inside* a submodule of the thread's worktree.
diffRoutes.get('/:threadId/diff/submodule/file', submoduleFileHandler(threadScope));

// GET /api/git/:threadId/diff/file
diffRoutes.get('/:threadId/diff/file', fileDiffHandler(threadScope));

// GET /api/git/:threadId/diff
diffRoutes.get('/:threadId/diff', async (c) => {
  const cwdResult = await requireSteerableThreadCwdFromContext(c);
  if (cwdResult.isErr()) return resultToResponse(c, cwdResult);
  const cwd = cwdResult.value;
  const notWorkTree = await rejectNonWorkTree(c, cwd);
  if (notWorkTree) return notWorkTree;
  const diffResult = await traced(c, 'git.diff', { threadId: c.req.param('threadId') }, () =>
    getDiff(cwd),
  );
  if (diffResult.isErr()) return resultToResponse(c, diffResult);
  return c.json(diffResult.value);
});

async function requireBranchWorktree(
  c: Context<HonoEnv>,
  cwd: string,
): Promise<Result<{ branch: string; worktreePath: string }, DomainError>> {
  const branch = c.req.query('branch')?.trim();
  if (!branch) {
    return err(badRequest('Missing required query parameter: branch'));
  }
  const resolved = await resolveBranchWorktreePath(cwd, branch);
  if (resolved.isErr()) return err(resolved.error);
  if (!resolved.value) {
    return err(notFound(`Branch '${branch}' is not checked out in any worktree`));
  }
  return ok({ branch, worktreePath: resolved.value });
}

// GET /api/git/(project/:projectId | :threadId)/branch-uncommitted/files?branch=<branch>
// Lists uncommitted files in the worktree where `branch` is checked out.
// Not on the server's steer allow-list, matching branch-uncommitted-stats.
onBothCheckouts(diffRoutes, 'GET', '/branch-uncommitted/files', async (c, { cwd, ids }) => {
  const target = await requireBranchWorktree(c, cwd);
  if (target.isErr()) return resultToResponse(c, target);
  const { branch, worktreePath } = target.value;
  const notWorkTree = await rejectNonWorkTree(c, worktreePath);
  if (notWorkTree) return notWorkTree;
  return respondSummary(c, 'git.branch_uncommitted_files', { ...ids, branch }, () =>
    getDiffSummary(worktreePath),
  );
});

// GET /api/git/(project/:projectId | :threadId)/branch-uncommitted/file?branch=<branch>&path=<path>&staged=<true|false>
// Returns the single-file diff in the worktree where `branch` is checked out.
onBothCheckouts(diffRoutes, 'GET', '/branch-uncommitted/file', async (c, { cwd, ids }) => {
  const target = await requireBranchWorktree(c, cwd);
  if (target.isErr()) return resultToResponse(c, target);
  const filePath = c.req.query('path');
  if (!filePath) {
    return resultToResponse(c, err(badRequest('Missing required query parameter: path')));
  }
  const { branch, worktreePath } = target.value;
  return respondFileDiff(c, worktreePath, filePath, 'git.branch_uncommitted_file', {
    ...ids,
    branch,
  });
});
