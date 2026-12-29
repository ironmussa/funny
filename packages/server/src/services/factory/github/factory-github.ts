/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The factory's GitHub side (change issue-factory, phase 2): resolve a project's
 * repository and list the open, labelled issues the watcher admits. The repo URL
 * is read from the project's own runner (its checkout's `origin`, the same call
 * sandbox launch uses); issues are read with a repository-scoped GitHub App
 * installation token capped by the enabler's own access — the identical token
 * path sandbox threads use. Neither the enabler's PAT nor the App key is ever
 * part of a result.
 */

import { createGithubRest, createRepoGithub, type GithubRest } from '@funny/core/github-app';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';

import { accessCapToken } from '../../github-app/access-cap-token.js';
import { loadGithubAppConfig, sqlSettingsStore } from '../../github-app/app-config.js';
import { githubRepoOf } from '../../github-app/repo-url.js';
import { createGithubAppTokenIssuer, type RepoToken } from '../../github-app/token-issuer.js';
import { userConnections } from '../../github-app/user-connection.js';
import type { RunnerPorts } from '../../runner-thread-launcher.js';
import { createSandboxRunnerCalls } from '../../thread-sandboxes/sandbox-runner-calls.js';
import type {
  FactoryHost,
  FactoryIssue,
  FactoryRepoReader,
  HostAccessError,
} from '../host/index.js';
import { passedInAnotherRun, rerunEveryFailedJob } from './factory-check-reruns.js';
import { hostResult } from './factory-host-errors.js';
import { hostLaneBranches, hostLaneReports } from './factory-host-facing.js';
import { labelNames } from './factory-issue-writes.js';
import {
  createFactoryPullRequests,
  type FactoryPullRequestsDeps,
  serverOnlyGithubFor,
} from './factory-pull-requests.js';
import { createFactoryRepoReads, type FactoryRepoReadCache } from './factory-repo-reads.js';

/** The host's ports and records, under the names this adapter and its tests use. */
export type { FactoryIssue, FactoryRepoReader } from '../host/index.js';
export type FactoryGithubPort = FactoryHost;

const USER_AGENT = 'funny-issue-factory';

interface RawIssue {
  number: number;
  title: string;
  html_url: string;
  updated_at?: string;
  pull_request?: unknown;
  labels?: Array<string | { name?: string }>;
}

/** Open, labelled issues from GitHub, oldest first, with PRs filtered out. */
/**
 * The most labelled issues one listing returns (one page, oldest first). A
 * listing this long may leave issues out, so the watcher does not read an
 * issue's absence from it as its label having been taken off.
 */
export const READY_ISSUES_PAGE = 100;

function fetchIssues(
  rest: GithubRest,
  repoToken: RepoToken,
  repo: string,
  label: string,
): ResultAsync<FactoryIssue[], HostAccessError> {
  const query = new URLSearchParams({
    state: 'open',
    labels: label,
    sort: 'created',
    direction: 'asc',
    per_page: String(READY_ISSUES_PAGE),
  });
  const githubError = (message: string): HostAccessError => ({ kind: 'github-error', message });
  return rest(`/repos/${repo}/issues?${query.toString()}`, {
    method: 'GET',
    auth: `Bearer ${repoToken.token}`,
  })
    .mapErr((e) => githubError(e.message))
    .andThen((res) => {
      if (!res.ok) {
        return errAsync<FactoryIssue[], HostAccessError>(
          githubError(`GitHub answered ${res.status} for ${repo}`),
        );
      }
      // SAFETY: res.ok held; GitHub's list-issues endpoint answers a JSON array of issue objects.
      return ResultAsync.fromPromise(res.json() as Promise<RawIssue[]>, () =>
        githubError('unreadable issues response'),
      ).map((raw) =>
        // GitHub's issues endpoint also returns PRs; they carry `pull_request`.
        raw
          .filter((i) => !i.pull_request)
          .map((i) => ({
            number: i.number,
            title: i.title,
            url: i.html_url,
            labels: labelNames(i.labels),
            updatedAt: i.updated_at,
          })),
      );
    });
}

/**
 * The branch a reader's "base" is (change factory-lanes, D3): the one recorded
 * on the run it reads for, else the factory's "merge into" setting (null: the
 * repository's default branch). The setting is not read when the run has one.
 */
export async function readerBaseBranch(
  reader: FactoryRepoReader,
  settingOf: (ownerId: string, projectId: string) => Promise<string | null>,
): Promise<string | null> {
  return reader.baseBranch || settingOf(reader.ownerId, reader.projectId);
}

/** The production GitHub side: the project's runner for the repo, the deployment's App for tokens. */
export function createFactoryGithub(
  ports: RunnerPorts,
  /** The factory's "merge into" branch setting for an enabler's project, or null. */
  baseBranchOf: (ownerId: string, projectId: string) => Promise<string | null>,
  fetchImpl?: typeof fetch,
): FactoryHost {
  const rest = createGithubRest({ fetch: fetchImpl, userAgent: USER_AGENT });
  const runnerCalls = createSandboxRunnerCalls({
    requests: ports.requests,
    presence: ports.presence,
  });
  const tokenIssuer = createGithubAppTokenIssuer({
    app: () => loadGithubAppConfig(process.env, sqlSettingsStore),
    connectionRefused: (token) => userConnections.tokenRefused(token),
    fetch: fetchImpl,
  });

  // The factory's enabler may be a member, not the project owner: cap by their
  // own access (access-cap-token), never by the owner's project token.
  const ownerToken = accessCapToken;
  /** A connection that cannot see the repository is, for the factory, no access to it. */
  const issue = (repo: string, token: string | null) =>
    tokenIssuer.issue(repo, token).mapErr(({ kind, message }): HostAccessError => ({
      kind: kind === 'not-reachable' ? 'no-access' : kind,
      message,
    }));

  const RESOLVE_REPO_TTL_MS = 10 * 60_000;
  const resolveRepoCache = new Map<string, { value: string; expiresAt: number }>();
  const resolveRepoInflight = new Map<string, Promise<string | null>>();
  const repoReadCache: FactoryRepoReadCache = { defaultBranches: new Map() };

  /** GitHub on the enabler's behalf: the App token for the repo, capped by their access. */
  const githubFor = (reader: FactoryRepoReader) =>
    createRepoGithub({
      tokenFor: (repo) =>
        ResultAsync.fromSafePromise(ownerToken(reader.ownerId, reader.projectId))
          .andThen((token) => issue(repo, token))
          .map((repoToken) => repoToken.token),
      fetch: fetchImpl,
      userAgent: USER_AGENT,
    });
  const reads = (reader: FactoryRepoReader) =>
    createFactoryRepoReads(
      reader.repo,
      githubFor(reader),
      () => readerBaseBranch(reader, baseBranchOf),
      repoReadCache,
    );

  const issueActionsRerunner = (repo: string, token: string | null) =>
    tokenIssuer.issueActionsRerunner(repo, token);
  const pullRequestDeps: FactoryPullRequestsDeps = {
    issue,
    ownerToken,
    issueCheckPublisher: (repo, token) => tokenIssuer.issueCheckPublisher(repo, token),
    issueStatusPublisher: (repo, token) => tokenIssuer.issueStatusPublisher(repo, token),
    issueActionsRerunner,
    appId: () => tokenIssuer.appId(),
    fetch: fetchImpl,
  };

  return {
    async resolveRepo(userId, projectId) {
      const key = `${userId}::${projectId}`;
      const cached = resolveRepoCache.get(key);
      if (cached && cached.expiresAt > Date.now()) return cached.value;

      const inflight = resolveRepoInflight.get(key);
      if (inflight) return inflight;

      const req: Promise<string | null> = (async () => {
        const remote = await runnerCalls.projectRemoteUrl({ userId, projectId });
        const repo = remote.isOk() ? githubRepoOf(remote.value) : null;
        if (repo) {
          resolveRepoCache.set(key, { value: repo, expiresAt: Date.now() + RESOLVE_REPO_TTL_MS });
        }
        return repo;
      })();
      resolveRepoInflight.set(key, req);
      const clear = () => {
        if (resolveRepoInflight.get(key) === req) resolveRepoInflight.delete(key);
      };
      req.then(clear, clear);
      return req;
    },

    listReadyIssues({ repo, ownerId, projectId, label }) {
      return ResultAsync.fromSafePromise(ownerToken(ownerId, projectId))
        .andThen((token) => issue(repo, token))
        .andThen((repoToken) => fetchIssues(rest, repoToken, repo, label));
    },

    getIssue: (reader, issueNumber) => hostResult(reads(reader).getIssue(issueNumber)),
    getIssues: (reader, numbers) => hostResult(reads(reader).getIssues(numbers)),
    dependencies: {
      blockers: (reader, issueNumber) => hostResult(reads(reader).blockers(issueNumber)),
      addBlocker: (reader, issueNumber, blocker) =>
        hostResult(reads(reader).addBlocker(issueNumber, blocker)),
      removeBlocker: (reader, issueNumber, blocker) =>
        hostResult(reads(reader).removeBlocker(issueNumber, blocker)),
    },
    subIssues: {
      add: (reader, parent, child) => hostResult(reads(reader).addSubIssue(parent, child)),
      list: (reader, parent) => hostResult(reads(reader).subIssues(parent)),
    },
    markedIssues: (reader, marker, since) => hostResult(reads(reader).markedIssues(marker, since)),
    listIssues: (reader, query) => hostResult(reads(reader).listIssues(query)),
    editLabels: (reader, issueNumber, labels) =>
      hostResult(reads(reader).editLabels(issueNumber, labels)),
    reopenIssue: (reader, issueNumber) => hostResult(reads(reader).reopenIssue(issueNumber)),
    listDefaultBranchDir: (reader, path, kind) =>
      hostResult(reads(reader).listDefaultBranchDir(path, kind)),
    readDefaultBranchFile: (reader, path) => hostResult(reads(reader).readDefaultBranchFile(path)),
    defaultBranchHead: (reader) => hostResult(reads(reader).defaultBranchHead()),
    readFileAt: (reader, path, ref) => hostResult(reads(reader).readFileAt(path, ref)),
    listFolderAt: (reader, path, sha) => hostResult(reads(reader).listFolderAt(path, sha)),
    proposeFile: (reader, file) => hostResult(reads(reader).proposeFile(file)),
    findPullRequest: (reader, branch, state) =>
      hostResult(reads(reader).findPullRequest(branch, state)),
    branchAhead: (reader, branch, against) =>
      hostResult(reads(reader).branchAhead(branch, against)),
    defaultBranch: (reader) => hostResult(reads(reader).defaultBranch()),
    relabelIssue: (reader, issueNumber, labels) =>
      hostResult(reads(reader).relabelIssue(issueNumber, labels)),
    commentOnIssue: (reader, issueNumber, body) =>
      hostResult(reads(reader).commentOnIssue(issueNumber, body)),
    createIssue: (reader, issue) => hostResult(reads(reader).createIssue(issue)),
    closeIssue: (reader, issueNumber, reason) =>
      hostResult(reads(reader).closeIssue(issueNumber, reason)),
    ensureBranch: (reader, branch) => hostResult(reads(reader).ensureBranch(branch)),
    branchExists: (reader, branch) => hostResult(reads(reader).branchExists(branch)),
    branchContains: (reader, branch, sha) => hostResult(reads(reader).branchContains(branch, sha)),
    mergeCommit: (reader, number) => hostResult(reads(reader).mergeCommit(number)),
    laneBranches: (reader) => hostLaneBranches(reads(reader)),
    laneReports: (reader) => hostLaneReports(reads(reader)),
    mayWrite: (reader) =>
      hostResult(
        ResultAsync.fromSafePromise(ownerToken(reader.ownerId, reader.projectId))
          .andThen((token) => issue(reader.repo, token))
          .map((repoToken) => repoToken.level === 'write')
          // No token at all: they cannot even read it.
          .orElse((error) => (error.kind === 'no-access' ? okAsync(false) : errAsync(error))),
      ),
    branchState: (reader, branch) => hostResult(reads(reader).branchState(branch)),
    passedElsewhere: (reader, sha, checks) =>
      hostResult(passedInAnotherRun(githubFor(reader), reader.repo, sha, checks)),
    rerunFailedChecks: (reader, checks) => {
      const who = { userId: reader.ownerId, projectId: reader.projectId };
      const github = serverOnlyGithubFor(pullRequestDeps, who, issueActionsRerunner);
      return hostResult(rerunEveryFailedJob(github, reader.repo, checks));
    },
    mergeCommitState: (reader, number) => hostResult(reads(reader).mergeCommitState(number)),
    issueText: (reader, issueNumber) => hostResult(reads(reader).issueText(issueNumber)),
    activitySince: (reader, number, since) =>
      hostResult(reads(reader).activitySince(number, since)),
    commitsSince: (reader, branch, since) => hostResult(reads(reader).commitsSince(branch, since)),
    revertPullRequest: (reader, number, text) =>
      hostResult(reads(reader).revertPullRequest(number, text)),

    pullRequests: createFactoryPullRequests(pullRequestDeps),
  };
}
