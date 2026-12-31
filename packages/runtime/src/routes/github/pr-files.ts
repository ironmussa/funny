import { getRemoteUrl } from '@funny/core/git';
import type { PRFile, PRCommit } from '@funny/shared';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { isString } from '../../lib/value-guards.js';
import { recordedGithubWrite } from '../../services/github-write-activity.js';
import type { HonoEnv } from '../../types/hono-env.js';
import { parseJsonBody } from '../../validation/request.js';
import {
  fetchAllPages,
  githubApiFetch,
  githubPrFor,
  githubRepoFor,
  parseGithubOwnerRepo,
  requireAccessibleProject,
  resolveGithubToken,
} from './helpers.js';
import { fetchPRCommitExtras } from './pr-commits-graphql.js';
import { mapCommitToPRCommit } from './prs.js';
import { positiveIntParam, readPaging } from './query.js';

export const prFileRoutes = new Hono<HonoEnv>();

/** A changed file as GitHub's PR files / commit endpoints report it. */
function mapPrFile(f: any): PRFile {
  return {
    sha: f.sha ?? '',
    filename: f.filename ?? '',
    status: f.status ?? 'modified',
    additions: f.additions ?? 0,
    deletions: f.deletions ?? 0,
    changes: f.changes ?? 0,
    patch: f.patch,
    previous_filename: f.previous_filename,
  };
}

const prRevertFileBodySchema = z
  .object({
    projectId: z.string().optional(),
    prNumber: z.union([z.number(), z.string()]).optional(),
    filePath: z.string().optional(),
  })
  .passthrough();

// ── PR Files (changed files in a pull request) ────────────────

prFileRoutes.get('/pr-files', async (c) => {
  const commitSha = c.req.query('commitSha') || undefined;
  const access = await githubPrFor(c);
  if (access instanceof Response) return access;
  const { owner, repo, token, prNumber } = access;

  try {
    // If a specific commit is requested, get the diff for that commit only
    if (commitSha) {
      const res = await githubApiFetch(`/repos/${owner}/${repo}/commits/${commitSha}`, token);
      if (!res.ok) {
        return c.json({ error: `GitHub API error: ${res.status}` }, 502);
      }
      const data = await res.json();
      return c.json({ files: (data.files ?? []).map(mapPrFile) });
    }

    // Otherwise, get all changed files across the entire PR (paginated)
    const pages = await fetchAllPages(`/repos/${owner}/${repo}/pulls/${prNumber}/files`, token);
    if (!pages.ok) return c.json({ error: `GitHub API error: ${pages.status}` }, 502);
    return c.json({ files: pages.items.map(mapPrFile) });
  } catch (error: any) {
    return c.json({ error: error.message }, 502);
  }
});

// ── PR Commits (list commits in a pull request) ───────────────

prFileRoutes.get('/pr-commits', async (c) => {
  const access = await githubPrFor(c);
  if (access instanceof Response) return access;
  const { owner, repo, token, prNumber } = access;

  try {
    const [pages, extras] = await Promise.all([
      fetchAllPages(`/repos/${owner}/${repo}/pulls/${prNumber}/commits`, token),
      // The list is still useful without them (a token that cannot read checks).
      fetchPRCommitExtras(owner, repo, prNumber, token).catch((error: Error) => {
        log.warn('pull request commit authors and checks failed', {
          namespace: 'github-prs',
          repo: `${owner}/${repo}`,
          error: error.message,
        });
        return null;
      }),
    ]);
    if (!pages.ok) return c.json({ error: `GitHub API error: ${pages.status}` }, 502);
    const commits: PRCommit[] = pages.items.map((cm) => ({
      ...mapCommitToPRCommit(cm),
      ...extras?.get(cm.sha),
    }));
    return c.json({ commits });
  } catch (error: any) {
    return c.json({ error: error.message }, 502);
  }
});

// ── Commit Authors (avatar_url per SHA for commit history view) ──────

interface CommitAuthorEntry {
  sha: string;
  login: string | null;
  avatar_url: string;
}

const COMMIT_AUTHORS_SHA_TTL_MS = 30 * 60_000; // commit history from a SHA is immutable
const COMMIT_AUTHORS_REF_TTL_MS = 5 * 60_000;
/** How long GitHub is not asked again about commits it did not know. */
const COMMIT_AUTHORS_UNKNOWN_TTL_MS = 2 * 60_000;
const COMMIT_AUTHORS_CACHE_MAX = 200;
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

/**
 * One page of GitHub's commit list. `shas` names every commit of the page,
 * `authors` only those GitHub links to an account: a reader needs both to tell
 * "this commit has no avatar" from "this commit was not asked about yet".
 */
interface CommitAuthorsPage {
  authors: CommitAuthorEntry[];
  shas: string[];
}

const NO_COMMIT_AUTHORS: CommitAuthorsPage = { authors: [], shas: [] };

const commitAuthorsCache = new Map<string, { page: CommitAuthorsPage; expiresAt: number }>();
const commitAuthorsInflight = new Map<string, Promise<CommitAuthorsPage | null>>();

function commitAuthorsTtlMs(sha: string | undefined): number {
  return sha && HEX_SHA_RE.test(sha) ? COMMIT_AUTHORS_SHA_TTL_MS : COMMIT_AUTHORS_REF_TTL_MS;
}

function storeCommitAuthors(key: string, page: CommitAuthorsPage, ttlMs: number): void {
  if (commitAuthorsCache.size >= COMMIT_AUTHORS_CACHE_MAX) {
    const oldest = commitAuthorsCache.keys().next().value;
    if (oldest !== undefined) commitAuthorsCache.delete(oldest);
  }
  commitAuthorsCache.set(key, { page, expiresAt: Date.now() + ttlMs });
}

export function resetCommitAuthorsCacheForTests(): void {
  commitAuthorsCache.clear();
  commitAuthorsInflight.clear();
}

prFileRoutes.get('/commit-authors', async (c) => {
  const userId = c.get('userId');
  const projectId = c.req.query('projectId');
  if (!projectId) return c.json({ error: 'projectId is required' }, 400);

  const project = await requireAccessibleProject(projectId, userId, c.get('organizationId'));
  if (!project) return c.json({ error: 'Project not found' }, 404);

  const sha = c.req.query('sha') || undefined;
  const { page, perPage } = readPaging(c, 100);
  const cacheKey = `${projectId}::${sha ?? ''}::${page}::${perPage}`;

  const cached = commitAuthorsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return c.json(cached.page);
  }

  let inflight = commitAuthorsInflight.get(cacheKey);
  if (!inflight) {
    inflight = (async (): Promise<CommitAuthorsPage | null> => {
      const remoteResult = await getRemoteUrl(project.path);
      if (remoteResult.isErr() || !remoteResult.value) return NO_COMMIT_AUTHORS;
      const parsed = parseGithubOwnerRepo(remoteResult.value);
      if (!parsed) return NO_COMMIT_AUTHORS;

      const resolved = await resolveGithubToken(userId);
      const token = resolved?.token ?? null;

      const qs = new URLSearchParams({ per_page: String(perPage), page: String(page) });
      if (sha) qs.set('sha', sha);
      const apiPath = `/repos/${parsed.owner}/${parsed.repo}/commits?${qs.toString()}`;

      try {
        // A SHA GitHub does not know (a commit not pushed yet) answers 404 or
        // 422 on every refresh of the graph: the gateway keeps that answer.
        const res = await githubApiFetch(apiPath, token, undefined, {
          negativeMs: COMMIT_AUTHORS_UNKNOWN_TTL_MS,
        });
        if (!res.ok) return null;
        // SAFETY: GitHub's list-commits response for a 2xx answer (checked above)
        // is an array of commits; each field is read optionally below.
        const data = (await res.json()) as any[];
        const authors: CommitAuthorEntry[] = data
          .map((item: any) => ({
            sha: item.sha,
            login: item.author?.login ?? null,
            avatar_url: item.author?.avatar_url ?? null,
          }))
          .filter((a): a is CommitAuthorEntry => Boolean(a.sha && a.avatar_url));
        const shas = data
          .map((item: any) => item.sha)
          .filter((value): value is string => typeof value === 'string' && value.length > 0);
        const page: CommitAuthorsPage = { authors, shas };
        storeCommitAuthors(cacheKey, page, commitAuthorsTtlMs(sha));
        return page;
      } catch {
        return null;
      }
    })();
    commitAuthorsInflight.set(cacheKey, inflight);
    const clear = () => {
      if (commitAuthorsInflight.get(cacheKey) === inflight) {
        commitAuthorsInflight.delete(cacheKey);
      }
    };
    inflight.then(clear, clear);
  }

  return c.json((await inflight) ?? NO_COMMIT_AUTHORS);
});

// ── PR File Content (get full file content from base and head branches) ──────

prFileRoutes.get('/pr-file-content', async (c) => {
  const projectId = c.req.query('projectId');
  const prNumber = positiveIntParam(c, 'prNumber');
  const filePath = c.req.query('filePath');
  if (!projectId || !prNumber || !filePath) {
    return c.json({ error: 'projectId, prNumber, and filePath are required' }, 400);
  }

  const access = await githubRepoFor(c, projectId);
  if (access instanceof Response) return access;
  const { owner, repo, token } = access;

  try {
    const prRes = await githubApiFetch(`/repos/${owner}/${repo}/pulls/${prNumber}`, token);
    if (!prRes.ok) {
      return c.json({ error: `Failed to fetch PR: ${prRes.status}` }, 502);
    }
    const prData = await prRes.json();
    const baseRef = prData.base?.ref;
    // By commit, not by name: a fork's branch can have the name of one of this
    // repository's branches, and GitHub serves a fork's head commit here.
    const headSha = prData.head?.sha;

    // Fetch both base and head versions in parallel
    const encodedPath = encodeURIComponent(filePath);
    const [baseRes, headRes] = await Promise.all([
      githubApiFetch(
        `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(baseRef)}`,
        token,
        {
          headers: { Accept: 'application/vnd.github.raw+json' },
        },
      ),
      githubApiFetch(
        `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(headSha)}`,
        token,
        {
          headers: { Accept: 'application/vnd.github.raw+json' },
        },
      ),
    ]);

    const baseContent = baseRes.ok ? await baseRes.text() : '';
    const headContent = headRes.ok ? await headRes.text() : '';

    return c.json({ baseContent, headContent });
  } catch (error: any) {
    return c.json({ error: error.message }, 502);
  }
});

// ── PR Revert File (revert a file to its base branch state) ──────

prFileRoutes.post('/pr-revert-file', async (c) => {
  const parsed = await parseJsonBody(c, prRevertFileBodySchema);
  if (parsed.isErr()) return c.json({ error: parsed.error.message }, 400);
  const body = parsed.value;
  const { projectId, prNumber, filePath } = body;
  if (!projectId || !prNumber || !filePath) {
    return c.json({ error: 'projectId, prNumber, and filePath are required' }, 400);
  }

  const access = await githubRepoFor(c, projectId);
  if (access instanceof Response) return access;
  const { owner, repo, token } = access;

  // Recorded as a `github.write` activity (track-user-and-scheduled-actions).
  return recordedGithubWrite(
    {
      userId: c.get('userId'),
      projectId,
      title: `Revert ${filePath} in ${owner}/${repo}#${prNumber}`,
      input: {
        action: 'pr-revert-file',
        prNumber: Number(prNumber),
        filePath,
        repo: `${owner}/${repo}`,
      },
      effectsOf: () => [{ effect: 'file-reverted', target: filePath }],
      resultRefOf: () => ({ prUrl: `https://github.com/${owner}/${repo}/pull/${prNumber}` }),
    },
    () => revertPullRequestFile(c, { owner, repo, token, prNumber, filePath }),
  );
});

async function revertPullRequestFile(
  c: Context<HonoEnv>,
  args: { owner: string; repo: string; token: string; prNumber: number | string; filePath: string },
): Promise<Response> {
  const { owner, repo, token, prNumber, filePath } = args;
  try {
    // 1. Get the PR to know the base and head branches
    const prRes = await githubApiFetch(`/repos/${owner}/${repo}/pulls/${prNumber}`, token);
    if (!prRes.ok) {
      return c.json({ error: `Failed to fetch PR: ${prRes.status}` }, 502);
    }
    const prData = await prRes.json();
    const baseRef = prData.base?.ref;
    const headRef = prData.head?.ref;
    if (!baseRef || !headRef) {
      return c.json({ error: 'Could not determine PR branches' }, 400);
    }
    // The branch below is written in this repository, where a fork's branch
    // name may be another branch.
    if (!prData.head.repo || prData.head.repo.full_name !== prData.base.repo?.full_name) {
      return c.json(
        { error: 'This pull request comes from a fork: its files cannot be reverted from funny' },
        409,
      );
    }

    // 2. Get the file content from the base branch
    const baseFileRes = await githubApiFetch(
      `/repos/${owner}/${repo}/contents/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(baseRef)}`,
      token,
    );

    // A file the base branch does not have was added in the PR: reverting
    // deletes it from the head branch. Otherwise it gets the base version.
    const file = { owner, repo, token, filePath, headRef };
    if (baseFileRes.status === 404) return deleteAddedFile(c, file);
    if (!baseFileRes.ok) {
      return c.json({ error: `Failed to fetch base file: ${baseFileRes.status}` }, 502);
    }
    const baseFileData = await baseFileRes.json();
    return restoreBaseFile(c, file, baseRef, baseFileData.content);
  } catch (error: any) {
    return c.json({ error: error.message }, 502);
  }
}

interface PullRequestFile {
  owner: string;
  repo: string;
  token: string;
  filePath: string;
  headRef: string;
}

/** The file's blob sha on the head branch (GitHub needs it to change the file), or a response. */
async function headFileSha(c: Context<HonoEnv>, f: PullRequestFile): Promise<string | Response> {
  const res = await githubApiFetch(
    `/repos/${f.owner}/${f.repo}/contents/${encodeURIComponent(f.filePath)}?ref=${encodeURIComponent(f.headRef)}`,
    f.token,
  );
  if (res.status === 404) return c.json({ error: 'File not found on head branch' }, 404);
  if (!res.ok) return c.json({ error: `Failed to fetch head file: ${res.status}` }, 502);
  return (await res.json()).sha;
}

/** Body of GitHub's contents API write, minus the `sha` and `branch` added here. */
interface HeadFileWriteBody {
  /** Commit message. */
  message: string;
  /** New file content, base64 (PUT only). */
  content?: string;
}

/** Write the file on the head branch (`method` PUT to update, DELETE to remove). */
async function writeHeadFile(
  c: Context<HonoEnv>,
  f: PullRequestFile,
  method: 'PUT' | 'DELETE',
  body: HeadFileWriteBody,
  action: 'deleted' | 'reverted',
): Promise<Response> {
  const sha = await headFileSha(c, f);
  if (!isString(sha)) return sha;
  const res = await githubApiFetch(
    `/repos/${f.owner}/${f.repo}/contents/${encodeURIComponent(f.filePath)}`,
    f.token,
    {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, sha, branch: f.headRef }),
    },
  );
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const verb = method === 'DELETE' ? 'delete' : 'update';
    return c.json({ error: errBody.message || `Failed to ${verb} file: ${res.status}` }, 502);
  }
  return c.json({ ok: true, action });
}

function deleteAddedFile(c: Context<HonoEnv>, f: PullRequestFile): Promise<Response> {
  return writeHeadFile(
    c,
    f,
    'DELETE',
    { message: `revert: remove ${f.filePath} (not in base branch)` },
    'deleted',
  );
}

function restoreBaseFile(
  c: Context<HonoEnv>,
  f: PullRequestFile,
  baseRef: string,
  content: string,
): Promise<Response> {
  return writeHeadFile(
    c,
    f,
    'PUT',
    { message: `revert: restore ${f.filePath} to ${baseRef}`, content },
    'reverted',
  );
}
