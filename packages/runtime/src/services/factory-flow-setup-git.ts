/**
 * Factory flow setup commit, push, and pull-request operations on the runner
 * (openspec factory-flow-bootstrap, D4 / Task 3.4).
 *
 * Commits ONLY the exact setup files provided (the flow file and any built-in
 * prompt files), verified against `expectedFlowSha`, on the published default
 * branch, pushes that commit by its id without `--force`, and classifies branch-protection / hook rejections so the
 * server can offer the pull-request fallback.
 */

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';

import {
  createPullRequest,
  evidenceGit,
  isSafeGitRefArg,
  type CreatedPullRequest,
} from '@funny/core/git';
import type { DomainError } from '@funny/shared/errors';
import type { ResultAsync } from 'neverthrow';

import { log } from '../lib/logger.js';

const ns = 'factory-flow-setup-git';

export interface SetupFileEntry {
  /** Repo-relative path under `.funny/`. */
  path: string;
  /** Exact UTF-8 content to write and commit. */
  content: string;
}

/** What the member confirmed, and the commit it was written on. */
interface ConfirmedSetupFiles {
  defaultBranch: string;
  /** The default branch's commit the setup started from. */
  baseSha: string;
  /** Exact files to commit; `files[0]` is the flow file whose sha is checked. */
  files: SetupFileEntry[];
  /** Expected lowercase hex SHA-256 of `files[0].content`. */
  expectedFlowSha: string;
  commitMessage: string;
}

export interface CommitAndPushSetupRequest extends ConfirmedSetupFiles {
  worktreePath: string;
  remote?: string;
}

export type CommitAndPushSetupResult =
  | { ok: true; commitSha: string }
  | {
      ok: false;
      kind: 'sha-mismatch' | 'invalid-path' | 'conflict' | 'branch-rule-rejected' | 'push-failed';
      message: string;
    };

export interface OpenSetupPRRequest extends CommitAndPushSetupRequest {
  setupBranch: string;
  title: string;
  body: string;
  githubToken?: string;
}

export type OpenSetupPRResult =
  | { ok: true; prUrl: string; prNumber: number | null }
  | { ok: false; message: string };

export interface SetupGitDeps {
  createPullRequest: (
    cwd: string,
    options: {
      title: string;
      body: string;
      baseBranch: string;
      headBranch: string;
      githubToken?: string;
    },
  ) => ResultAsync<CreatedPullRequest, DomainError>;
}

const defaultDeps: SetupGitDeps = {
  createPullRequest,
};

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Validates that a setup file path is strictly relative, normalized, and lives
 * under `.funny/`.
 */
function isSafeSetupFilePath(relPath: string): boolean {
  if (!relPath || relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('\0')) {
    return false;
  }
  const normalized = normalize(relPath).replace(/\\/g, '/');
  if (normalized.startsWith('..') || normalized.includes('/../') || normalized === '..') {
    return false;
  }
  return normalized.startsWith('.funny/') && normalized.length > '.funny/'.length;
}

const BRANCH_RULE_PATTERNS = [
  /\bGH006\b/i,
  /\bGH013\b/i,
  /protected branch/i,
  /repository rule violations/i,
  /pre-receive hook declined/i,
  /remote rejected.*hook declined/i,
  /hook declined/i,
  /changes must be made through a pull request/i,
  /required status check/i,
  /branch protection/i,
];

const NON_FAST_FORWARD_PATTERNS = [
  /non-fast-forward/i,
  /fetch first/i,
  /contains work that you do not have locally/i,
  /tip of your current branch is behind/i,
];

function isBranchRuleRejection(output: string): boolean {
  return BRANCH_RULE_PATTERNS.some((re) => re.test(output));
}

function isNonFastForwardRejection(output: string): boolean {
  if (isBranchRuleRejection(output)) return false;
  return NON_FAST_FORWARD_PATTERNS.some((re) => re.test(output));
}

/**
 * Extracts the human-readable `remote:` lines from git push stderr when
 * available, falling back to the trimmed stderr/stdout.
 */
function extractGitPushMessage(stderr: string, stdout: string): string {
  const combined = [stderr, stdout].filter(Boolean).join('\n');
  const remoteLines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^remote:/i.test(line))
    .map((line) => line.replace(/^remote:\s*/i, '').trim())
    .filter((line) => line.length > 0 && !/^(counting|compressing|total|resolving)/i.test(line));
  if (remoteLines.length > 0) {
    return remoteLines.join('\n').slice(0, 2000);
  }
  return combined.trim().slice(0, 2000) || 'git push failed';
}

type CommitFailure = Extract<CommitAndPushSetupResult, { ok: false }>;

const pushFailed = (message: string): CommitFailure => ({
  ok: false,
  kind: 'push-failed',
  message,
});

const gitOutput = (res: { stderr: string; stdout: string }): string =>
  res.stderr.trim() || res.stdout.trim();

/** Refuse a request outside `.funny/`, with bad refs, or whose flow file is not the confirmed one. */
function validateCommitRequest(request: ConfirmedSetupFiles, remote: string): CommitFailure | null {
  if (!isSafeGitRefArg(request.defaultBranch) || !isSafeGitRefArg(remote)) {
    return { ok: false, kind: 'invalid-path', message: 'Invalid git branch or remote name' };
  }
  if (request.files.length === 0) {
    return { ok: false, kind: 'invalid-path', message: 'No setup files provided' };
  }
  const outside = request.files.find((file) => !isSafeSetupFilePath(file.path));
  if (outside) {
    return {
      ok: false,
      kind: 'invalid-path',
      message: `Refusing to commit path outside .funny/: ${outside.path}`,
    };
  }
  const actualSha = sha256Hex(request.files[0]!.content);
  if (actualSha !== request.expectedFlowSha) {
    return {
      ok: false,
      kind: 'sha-mismatch',
      message: `Flow file digest mismatch (expected ${request.expectedFlowSha.slice(0, 12)}, got ${actualSha.slice(0, 12)})`,
    };
  }
  return null;
}

type Built = { ok: true; commitSha: string } | CommitFailure;

/** The blob of `path` in `commit`; null when it is not there. */
async function blobAt(cwd: string, commit: string, path: string): Promise<string | null> {
  const res = await evidenceGit.read(['rev-parse', '--verify', '--quiet', `${commit}:${path}`], {
    cwd,
    reject: false,
  });
  return res.exitCode === 0 ? res.stdout.trim() : null;
}

/** Fetch `branch` and answer the commit it is published at. */
async function fetchPublished(cwd: string, remote: string, branch: string): Promise<Built> {
  const fetched = await evidenceGit.network(
    ['fetch', '--no-tags', remote, `refs/heads/${branch}`],
    { cwd, reject: false, timeout: 60_000 },
  );
  if (fetched.exitCode !== 0) {
    return pushFailed(
      `Failed to fetch ${remote}/${branch}: ${extractGitPushMessage(fetched.stderr, fetched.stdout)}`,
    );
  }
  const head = await evidenceGit.read(['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], {
    cwd,
    reject: false,
  });
  if (head.exitCode !== 0) return pushFailed(`Failed to read ${remote}/${branch}`);
  return { ok: true, commitSha: head.stdout.trim() };
}

/** Write a tree that is `tip`'s with the confirmed blobs in place, through an index of its own. */
async function writeSetupTree(
  cwd: string,
  tip: string,
  blobs: { path: string; blob: string }[],
): Promise<{ ok: true; tree: string } | CommitFailure> {
  const scratch = mkdtempSync(join(tmpdir(), 'funny-setup-index-'));
  const options = { cwd, reject: false, env: { GIT_INDEX_FILE: join(scratch, 'index') } };
  try {
    const steps = [
      ['read-tree', tip],
      ...blobs.map(({ path, blob }) => [
        'update-index',
        '--add',
        '--cacheinfo',
        `100644,${blob},${path}`,
      ]),
    ];
    for (const args of steps) {
      const res = await evidenceGit.write(args, options);
      if (res.exitCode !== 0) return pushFailed(`Failed to stage setup files: ${gitOutput(res)}`);
    }
    const tree = await evidenceGit.write(['write-tree'], options);
    return tree.exitCode === 0
      ? { ok: true, tree: tree.stdout.trim() }
      : pushFailed(`Failed to stage setup files: ${gitOutput(tree)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * One commit on `tip` that holds the confirmed files and nothing else. It is
 * made from the request's text, never from the setup worktree: the agent can
 * write its files, its branch, its index and its hooks. Answers `tip` itself
 * when the files are already published, so a retry is idempotent.
 */
async function buildSetupCommit(
  cwd: string,
  tip: string,
  request: ConfirmedSetupFiles,
): Promise<Built> {
  const blobs: { path: string; blob: string }[] = [];
  for (const file of request.files) {
    const path = normalize(file.path).replace(/\\/g, '/');
    const hashed = await evidenceGit.write(['hash-object', '-w', '--stdin'], {
      cwd,
      reject: false,
      stdin: file.content,
    });
    if (hashed.exitCode !== 0) {
      return pushFailed(`Failed to store ${path}: ${gitOutput(hashed)}`);
    }
    const blob = hashed.stdout.trim();
    const published = await blobAt(cwd, tip, path);
    if (published === blob) continue;
    if (published !== (await blobAt(cwd, request.baseSha, path))) {
      return {
        ok: false,
        kind: 'conflict',
        message: `${path} changed on the default branch since this setup started.`,
      };
    }
    blobs.push({ path, blob });
  }
  if (blobs.length === 0) return { ok: true, commitSha: tip };

  const written = await writeSetupTree(cwd, tip, blobs);
  if (!written.ok) return written;
  const commit = await evidenceGit.write(
    ['commit-tree', written.tree, '-p', tip, '-m', request.commitMessage],
    { cwd, reject: false },
  );
  return commit.exitCode === 0
    ? { ok: true, commitSha: commit.stdout.trim() }
    : pushFailed(`Failed to commit setup files: ${gitOutput(commit)}`);
}

/** Fetch the default branch and build the confirmed commit on it. */
async function commitOnPublished(
  cwd: string,
  remote: string,
  request: ConfirmedSetupFiles,
): Promise<Built> {
  const tip = await fetchPublished(cwd, remote, request.defaultBranch);
  return tip.ok ? buildSetupCommit(cwd, tip.commitSha, request) : tip;
}

const pushRef = (cwd: string, remote: string, refspec: string) =>
  evidenceGit.network(['push', remote, refspec], { cwd, reject: false, timeout: 60_000 });

/**
 * Commits ONLY `request.files`, on the published default branch, and pushes
 * that commit by its id, without force. When the branch moved between the
 * fetch and the push, the commit is built again on the new head, once.
 */
export async function commitAndPushSetup(
  request: CommitAndPushSetupRequest,
): Promise<CommitAndPushSetupResult> {
  const remote = request.remote ?? 'origin';
  const invalid = validateCommitRequest(request, remote);
  if (invalid) return invalid;

  const cwd = request.worktreePath;
  const { defaultBranch } = request;
  const attempt = async () => {
    const built = await commitOnPublished(cwd, remote, request);
    if (!built.ok) return { built, push: null };
    const push = await pushRef(cwd, remote, `${built.commitSha}:refs/heads/${defaultBranch}`);
    return { built, push };
  };

  let { built, push } = await attempt();
  if (push && push.exitCode !== 0 && isNonFastForwardRejection(`${push.stderr}\n${push.stdout}`)) {
    log.info('Default branch moved; building the setup commit again', {
      namespace: ns,
      defaultBranch,
    });
    ({ built, push } = await attempt());
  }
  if (!built.ok || !push) return built;
  if (push.exitCode === 0) {
    log.info('Committed and pushed factory setup', {
      namespace: ns,
      defaultBranch,
      commitSha: built.commitSha,
    });
    return built;
  }

  const message = extractGitPushMessage(push.stderr, push.stdout);
  if (!isBranchRuleRejection(`${push.stderr}\n${push.stdout}`)) return pushFailed(message);
  log.info('Direct push rejected by branch rule', { namespace: ns, defaultBranch, message });
  return { ok: false, kind: 'branch-rule-rejected', message };
}

/**
 * Pushes the confirmed commit to the setup branch and opens a pull request to
 * the default branch using the member's token via `@funny/core/git`'s
 * `createPullRequest`. The push replaces what the setup branch holds: the
 * branch is funny's own, and its agent may have pushed to it.
 */
export async function pushSetupBranchAndOpenPR(
  request: OpenSetupPRRequest,
  deps: SetupGitDeps = defaultDeps,
): Promise<OpenSetupPRResult> {
  const remote = request.remote ?? 'origin';
  if (!isSafeGitRefArg(request.setupBranch) || request.setupBranch === request.defaultBranch) {
    return { ok: false, message: 'Invalid git branch or remote name' };
  }
  const invalid = validateCommitRequest(request, remote);
  if (invalid) return { ok: false, message: invalid.message };

  const cwd = request.worktreePath;
  const built = await commitOnPublished(cwd, remote, request);
  if (!built.ok) return { ok: false, message: built.message };
  const pushRes = await pushRef(
    cwd,
    remote,
    `+${built.commitSha}:refs/heads/${request.setupBranch}`,
  );
  if (pushRes.exitCode !== 0) {
    return {
      ok: false,
      message: `Failed to push setup branch ${request.setupBranch}: ${extractGitPushMessage(pushRes.stderr, pushRes.stdout)}`,
    };
  }

  const prResult = await deps.createPullRequest(cwd, {
    title: request.title,
    body: request.body,
    baseBranch: request.defaultBranch,
    headBranch: request.setupBranch,
    githubToken: request.githubToken,
  });

  if (prResult.isErr()) {
    return { ok: false, message: prResult.error.message };
  }

  log.info('Opened factory setup pull request', {
    namespace: ns,
    setupBranch: request.setupBranch,
    prUrl: prResult.value.prUrl,
    prNumber: prResult.value.prNumber,
  });

  return {
    ok: true,
    prUrl: prResult.value.prUrl,
    prNumber: prResult.value.prNumber,
  };
}
