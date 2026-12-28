import type { DiffSummaryResponse } from '@funny/shared';
import type { DomainError } from '@funny/shared/errors';
import { worktreeCheckoutKey } from '@funny/shared/git-checkout';
import type { Result } from 'neverthrow';

import { gitApi } from '@/lib/api/git';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { askGit, keptAnswer, viewCheckoutKey, viewRepositoryKey, type GitView } from './ask';

/**
 * What is uncommitted in a checkout, file by file. Every view that shows the
 * same folder (Changes, Activity, a tool card, the graph) shares each answer.
 */

type Answer<T> = Promise<Result<T, DomainError>>;

const SUMMARY = ['diff-summary'] as const;

/** The changed files of the checkout a view shows. */
export function askDiffSummary(view: GitView, signal?: AbortSignal): Answer<DiffSummaryResponse> {
  const { threadId, projectModeId } = view;
  return askGit(
    {
      place: viewCheckoutKey(view),
      what: SUMMARY,
      load: (abort) =>
        threadId
          ? gitApi.getDiffSummary(threadId, undefined, undefined, abort)
          : gitApi.projectDiffSummary(projectModeId ?? '', undefined, undefined, abort),
    },
    signal,
  );
}

/** The changed files as last read, when that is recent and nothing changed since. */
export function recentDiffSummary(
  view: GitView,
  withinMs: number,
  layer: DataLayer = getDataLayer(),
): DiffSummaryResponse | undefined {
  const question = { place: viewCheckoutKey(view, layer), what: SUMMARY };
  return keptAnswer<DiffSummaryResponse>(question, withinMs, layer)?.value;
}

interface FileDiffRequest {
  path: string;
  staged: boolean;
  /** The submodule the path is in, relative to the checkout. */
  submodule?: string;
  /** The whole file around the changes, not a few lines. */
  context?: 'full';
}

/** The diff of one changed file of the checkout a view shows. */
export function askFileDiff(
  view: GitView,
  { path, staged, submodule, context }: FileDiffRequest,
  signal?: AbortSignal,
): Answer<{ diff: string }> {
  const { threadId } = view;
  const project = view.projectModeId ?? '';
  const load = (abort: AbortSignal) => {
    if (submodule !== undefined) {
      return threadId
        ? gitApi.getSubmoduleFileDiff(threadId, submodule, path, staged, abort, context)
        : gitApi.projectSubmoduleFileDiff(project, submodule, path, staged, abort, context);
    }
    return threadId
      ? gitApi.getFileDiff(threadId, path, staged, abort, context)
      : gitApi.projectFileDiff(project, path, staged, abort, context);
  };
  const what = ['file-diff', submodule ?? null, path, staged, context ?? null];
  return askGit({ place: viewCheckoutKey(view), what, load }, signal);
}

/** The changed files inside a submodule of the checkout a view shows. */
export function askSubmoduleSummary(
  view: GitView,
  submodule: string,
  signal?: AbortSignal,
): Answer<DiffSummaryResponse> {
  const { threadId, projectModeId } = view;
  return askGit(
    {
      place: viewCheckoutKey(view),
      what: ['submodule-summary', submodule],
      load: (abort) =>
        threadId
          ? gitApi.getSubmoduleDiffSummary(threadId, submodule, abort)
          : gitApi.projectSubmoduleDiffSummary(projectModeId ?? '', submodule, abort),
    },
    signal,
  );
}

/** Another checkout of the repository a view shows, by the branch it is on. */
interface OtherCheckout {
  branch: string;
  worktreePath: string;
}

const otherPlace = (view: GitView, { worktreePath }: OtherCheckout) =>
  worktreeCheckoutKey(viewRepositoryKey(view), worktreePath);

/** The changed files of another checkout of the repository. */
export function askOtherCheckoutSummary(
  view: GitView,
  checkout: OtherCheckout,
  signal?: AbortSignal,
): Answer<DiffSummaryResponse> {
  const { threadId, projectModeId } = view;
  const { branch } = checkout;
  return askGit(
    {
      place: otherPlace(view, checkout),
      what: ['branch-files', branch],
      load: (abort) =>
        threadId
          ? gitApi.getBranchUncommittedFiles(threadId, branch, abort)
          : gitApi.projectBranchUncommittedFiles(projectModeId ?? '', branch, abort),
    },
    signal,
  );
}

/** The diff of one changed file of another checkout of the repository. */
export function askOtherCheckoutFileDiff(
  view: GitView,
  checkout: OtherCheckout,
  { path, staged }: Pick<FileDiffRequest, 'path' | 'staged'>,
  signal?: AbortSignal,
): Answer<{ diff: string }> {
  const { threadId, projectModeId } = view;
  const { branch } = checkout;
  return askGit(
    {
      place: otherPlace(view, checkout),
      what: ['branch-file-diff', branch, path, staged],
      load: (abort) =>
        threadId
          ? gitApi.getBranchUncommittedFileDiff(threadId, branch, path, staged, abort)
          : gitApi.projectBranchUncommittedFileDiff(
              projectModeId ?? '',
              branch,
              path,
              staged,
              abort,
            ),
    },
    signal,
  );
}
