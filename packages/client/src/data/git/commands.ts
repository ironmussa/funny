import type { DomainError } from '@funny/shared/errors';
import { errAsync, ResultAsync } from 'neverthrow';

import { gitApi } from '@/lib/api/git';
import {
  notifyGitHistoryChanged,
  notifyUncommittedStatsChanged,
} from '@/lib/git-history-invalidation';

import type { DataLayer } from '../data-layer';
import { branchesMayHaveChanged } from '../projects/branches';
import { readProject } from '../projects/read';
import { worktreesMayHaveChanged } from '../projects/worktrees';
import { getDataLayer } from '../runtime';
import { readThreadRow } from '../threads/read';
import { refreshGitStatus } from './actions';
import { viewRepositoryKey, type GitView } from './ask';
import { filesChanged } from './files-changed';
import { historyMayHaveChanged } from './history';
import { projectRemoteMayHaveChanged } from './remote';
import { stashesMayHaveChanged } from './stashes';

/**
 * The user's Git actions (openspec `git-repository-per-checkout`, D5). A command
 * says what it can change, and when it ends every view of those facts reads them
 * again, whether or not the one that started it is still there: a view neither
 * refreshes itself after an action nor knows who else shows the same.
 *
 * A command acts on the checkout it is given, never on "the open thread": an
 * action that asks for confirmation takes the target when it asks. It is sent
 * once. A failure, or an answer that got lost, is not sent again and nothing is
 * assumed: what it may have changed is read again too.
 */

/** Something views show that a command can change. */
type GitFact =
  /** What is uncommitted, and how the branch compares with its base. */
  | 'status'
  /** The changed files and their diffs. */
  | 'files'
  /** The commits and refs. */
  | 'history'
  /** The branch names, and the one the project's folder is on. */
  | 'branches'
  /** The folders of the repository and the branch of each. */
  | 'worktrees'
  /** What is uncommitted in the repository's other checkouts. */
  | 'other-checkouts'
  | 'stashes'
  /** Where the project's folder is published. */
  | 'remote';

/** The project whose lists are about the view's repository: none for a sandbox or another user's. */
function projectOf(view: GitView, layer: DataLayer): string | undefined {
  if (!view.threadId) return view.projectModeId ?? undefined;
  const projectId = readThreadRow(view.threadId, layer)?.projectId;
  return projectId && viewRepositoryKey(view, layer) === projectId ? projectId : undefined;
}

const READ_AGAIN: Record<GitFact, (view: GitView, layer: DataLayer) => void> = {
  status: (view, layer) => void refreshGitStatus(view.threadId, view.projectModeId, layer),
  files: filesChanged,
  history: (view, layer) => {
    historyMayHaveChanged(view, layer);
    const key = projectOf(view, layer) ?? view.threadId;
    if (key) notifyGitHistoryChanged(key);
  },
  branches: (view, layer) => {
    const projectId = projectOf(view, layer);
    if (projectId) void branchesMayHaveChanged(projectId, layer);
  },
  worktrees: (view, layer) => {
    const projectId = projectOf(view, layer);
    if (projectId) void worktreesMayHaveChanged(projectId, layer);
  },
  'other-checkouts': (view, layer) => {
    const key = projectOf(view, layer) ?? view.threadId;
    if (key) notifyUncommittedStatsChanged(key);
  },
  stashes: (view, layer) => void stashesMayHaveChanged(view, layer),
  remote: (view, layer) => {
    const projectId = projectOf(view, layer);
    if (projectId) void projectRemoteMayHaveChanged(projectId, layer);
  },
};

function readAgain(changed: readonly GitFact[], view: GitView, layer: DataLayer): void {
  if (layer.disposed) return;
  for (const fact of changed) READ_AGAIN[fact](view, layer);
}

type Request<Input extends unknown[], Answer> = (
  id: string,
  ...input: Input
) => ResultAsync<Answer, DomainError>;

const NO_CHECKOUT: DomainError = { type: 'BAD_REQUEST', message: 'No checkout to act on' };

/**
 * One command: what it can change, and its request for a thread's checkout and
 * for a project's folder.
 */
function command<Input extends unknown[], Answer>(
  changes: readonly GitFact[],
  requests: () => readonly [ofThread: Request<Input, Answer>, ofProject: Request<Input, Answer>],
) {
  return (view: GitView, ...input: Input): ResultAsync<Answer, DomainError> => {
    const layer = getDataLayer();
    const [ofThread, ofProject] = requests();
    const send = () => {
      if (view.threadId) return ofThread(view.threadId, ...input);
      return view.projectModeId ? ofProject(view.projectModeId, ...input) : errAsync(NO_CHECKOUT);
    };
    return thenReadAgain(send(), changes, view, layer);
  };
}

function thenReadAgain<Answer>(
  sent: ResultAsync<Answer, DomainError>,
  changes: readonly GitFact[],
  view: GitView,
  layer: DataLayer,
): ResultAsync<Answer, DomainError> {
  return new ResultAsync(
    Promise.resolve(sent).then((answer) => {
      readAgain(changes, view, layer);
      return answer;
    }),
  );
}

/** A command that only a project's folder has. */
function projectCommand<Input extends unknown[], Answer>(
  changes: readonly GitFact[],
  request: () => Request<Input, Answer>,
) {
  return (projectId: string, ...input: Input): ResultAsync<Answer, DomainError> => {
    const view = { threadId: undefined, projectModeId: projectId };
    return thenReadAgain(request()(projectId, ...input), changes, view, getDataLayer());
  };
}

/** A merge moves a branch that may be checked out elsewhere, and may remove the merged one. */
const MERGED = [
  'status',
  'files',
  'history',
  'branches',
  'worktrees',
  'other-checkouts',
] as const satisfies readonly GitFact[];

export const gitCommands = {
  stage: command(['status', 'files'], () => [gitApi.stageFiles, gitApi.projectStageFiles]),
  unstage: command(['status', 'files'], () => [gitApi.unstageFiles, gitApi.projectUnstageFiles]),
  stagePatch: command(['status', 'files'], () => [gitApi.stagePatch, gitApi.projectStagePatch]),
  ignore: command(['status', 'files'], () => [
    gitApi.addPatternsToGitignore,
    gitApi.projectAddPatternsToGitignore,
  ]),
  ignorePattern: command(['status', 'files'], () => [
    gitApi.addToGitignore,
    gitApi.projectAddToGitignore,
  ]),
  pushBranch: command(['status', 'history'], () => [gitApi.pushBranch, gitApi.projectPushBranch]),
  fetch: command(['status', 'history', 'branches'], () => [
    gitApi.fetchOrigin,
    gitApi.projectFetchOrigin,
  ]),
  pull: command(['status', 'files', 'history', 'branches'], () => [
    gitApi.pull,
    gitApi.projectPull,
  ]),
  /** Make a branch and switch the checkout to it. */
  createBranch: command(['status', 'history', 'branches', 'worktrees'], () => [
    gitApi.createBranch,
    gitApi.projectCreateBranch,
  ]),
  /** Throw away what is uncommitted in these files. */
  revertFiles: command(['status', 'files'], () => [gitApi.revertFiles, gitApi.projectRevertFiles]),
  /** Undo a commit with a new one. */
  revertCommit: command(['status', 'files', 'history'], () => [
    gitApi.revertCommit,
    gitApi.projectRevertCommit,
  ]),
  /** Undo the last commit and keep its changes. */
  resetSoft: command(['status', 'files', 'history'], () => [
    gitApi.resetSoft,
    gitApi.projectResetSoft,
  ]),
  /** Move the branch to a commit and throw away everything after it. */
  resetHard: command(['status', 'files', 'history'], () => [
    gitApi.resetHard,
    gitApi.projectResetHard,
  ]),
  /** Put the checkout on a commit, on no branch. */
  checkoutCommit: command(['status', 'files', 'history', 'branches', 'worktrees'], () => [
    gitApi.checkoutCommit,
    gitApi.projectCheckoutCommit,
  ]),
  // A stash is a commit the graph shows.
  stash: command(['status', 'files', 'history', 'stashes'], () => [
    gitApi.stash,
    gitApi.projectStash,
  ]),
  stashPop: command(['status', 'files', 'history', 'stashes'], () => [
    gitApi.stashPop,
    gitApi.projectStashPop,
  ]),
  /** Throw away the stash at a position. */
  stashDrop: command(['history', 'stashes'], () => [gitApi.stashDrop, gitApi.projectStashDrop]),
  /** Put back what a destructive command removed: whatever that command could change. */
  restoreSnapshot: command(
    ['status', 'files', 'history', 'branches', 'worktrees', 'stashes'],
    () => [gitApi.restoreSnapshot, gitApi.projectRestoreSnapshot],
  ),
  cherryPick: command(['status', 'files', 'history'], () => [
    gitApi.cherryPick,
    gitApi.projectCherryPick,
  ]),
  /** Merge the checkout's branch into another one, which may be another checkout's. */
  mergeInto: command(MERGED, () => [
    gitApi.mergeCurrentBranchInto,
    gitApi.projectMergeCurrentBranchInto,
  ]),
  rebaseOnto: command(['status', 'files', 'history'], () => [
    gitApi.rebaseCurrentBranchOnto,
    gitApi.projectRebaseCurrentBranchOnto,
  ]),
  resolveConflict: command(['status', 'files'], () => [
    gitApi.resolveConflict,
    gitApi.projectResolveConflict,
  ]),
  /** Write a commit message for what is uncommitted. Changes nothing. */
  writeCommitMessage: command([], () => [
    gitApi.generateCommitMessage,
    gitApi.projectGenerateCommitMessage,
  ]),
  /** Commit, push, merge or open a pull request: ends later, see {@link gitWorkflowEnded}. */
  startWorkflow: command([], () => [gitApi.startWorkflow, gitApi.projectStartWorkflow]),
};

export const projectGitCommands = {
  /** Make a GitHub repository of the project and push it there. */
  publish: projectCommand(['status', 'history', 'branches', 'remote'], () => gitApi.projectPublish),
  /** Say where the project is published. */
  setRemote: projectCommand(['status', 'remote'], () => gitApi.projectSetRemoteUrl),
};

/**
 * A workflow started with `startWorkflow`, here or elsewhere, ended.
 * The runner names it with the id of its thread, or of the project.
 */
export function gitWorkflowEnded(id: string, layer: DataLayer = getDataLayer()): void {
  const ofProject = !readThreadRow(id, layer) && !!readProject(id, layer);
  readAgain(
    MERGED,
    ofProject ? { threadId: undefined, projectModeId: id } : { threadId: id, projectModeId: null },
    layer,
  );
}
