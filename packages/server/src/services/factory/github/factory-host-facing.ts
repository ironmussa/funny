/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: infrastructure
 *
 * The adapter's GitHub clients as the host's ports name them (openspec
 * factory-host-ports): the same operations, each failure classified into a
 * host error (`hostResult`). The clients themselves keep GitHub's error, which
 * their own retries and fallbacks read.
 */

import type { IntegrationProvider } from '@funny/core/github-app';

import type {
  FactoryLandingHost,
  FactoryLaneBranches,
  FactoryLaneReportReads,
} from '../host/index.js';
import { hostResult } from './factory-host-errors.js';
import type { createFactoryRepoReads } from './factory-repo-reads.js';

type RepoReads = ReturnType<typeof createFactoryRepoReads>;

/** The branch operations of a lane sync and of "Finish lane". */
export function hostLaneBranches(reads: RepoReads): FactoryLaneBranches {
  return {
    branchHead: (branch) => hostResult(reads.branchHead(branch)),
    resetBranch: (branch, sha) => hostResult(reads.resetBranch(branch, sha)),
    mergeInto: (branch, sha, message) => hostResult(reads.mergeInto(branch, sha, message)),
    openPullRequest: (input) => hostResult(reads.openPullRequest(input)),
    deleteBranch: (branch) => hostResult(reads.deleteBranch(branch)),
    branchContains: (branch, sha) => hostResult(reads.branchContains(branch, sha)),
    ownCommits: (base, head) => hostResult(reads.ownCommits(base, head)),
    pickedCommits: (base, head) => hostResult(reads.pickedCommits(base, head)),
    cherryPick: (branch, sha) => hostResult(reads.cherryPick(branch, sha)),
  };
}

/** What the description of a lane's finish pull request is built from. */
export function hostLaneReports(reads: RepoReads): FactoryLaneReportReads {
  return {
    pullRequest: (number) => hostResult(reads.pullRequest(number)),
    setPullRequestBody: (number, body) => hostResult(reads.setPullRequestBody(number, body)),
    changedFiles: (base, head) => hostResult(reads.changedFiles(base, head)),
    pickPairs: (base, head) => hostResult(reads.pickPairs(base, head)),
    commitPatch: (sha) => hostResult(reads.commitPatch(sha)),
    checkRuns: (sha) => hostResult(reads.checkRuns(sha)),
  };
}

/** What the factory's own merge queue does on GitHub for one enabler. */
export function hostLanding(github: IntegrationProvider): FactoryLandingHost {
  return {
    branchRules: (repo, branch) => hostResult(github.branchRules(repo, branch)),
    branchHead: (repo, branch) => hostResult(github.branchHead(repo, branch)),
    setBranch: (repo, name, sha) => hostResult(github.setBranch(repo, name, sha)),
    mergeRefInto: (repo, branch, ref, message) =>
      hostResult(github.mergeRefInto(repo, branch, ref, message)),
    sameTreeCommit: (repo, sha, message) => hostResult(github.sameTreeCommit(repo, sha, message)),
    treeOf: (repo, sha) => hostResult(github.treeOf(repo, sha)),
    checks: (repo, sha, required) => hostResult(github.checks(repo, sha, required)),
    checkNames: (repo, sha) => hostResult(github.checkNames(repo, sha)),
    mergePullRequest: (repo, number, input) =>
      hostResult(github.mergePullRequest(repo, number, input)),
    pullRequestMergeability: (repo, number) =>
      hostResult(github.pullRequestMergeability(repo, number)),
    enqueueInHostQueue: (repo, number, sha) =>
      hostResult(github.enqueueInHostQueue(repo, number, sha)),
    deleteBranch: (repo, branch, retargetTo) =>
      hostResult(github.deleteBranch(repo, branch, retargetTo)),
    changedPaths: (repo, from, to) => hostResult(github.changedPaths(repo, from, to)),
  };
}
