/**
 * @domain subdomain: Project Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 */

import { readdirSync, existsSync, statSync, mkdirSync } from 'fs';
import { homedir, platform } from 'os';
import { join, parse as parsePath, resolve, normalize } from 'path';

import { getRemoteUrl, extractRepoName, initRepo } from '@funny/core/git';
import { createFileFilter } from '@funny/shared/file-filter';
import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import {
  listBrowseRoots,
  removeBrowseRoot,
  saveBrowseRoot,
} from '../services/browse-roots-store.js';
import { openDirectoryOnHost } from '../services/directory-opener.js';
import * as tm from '../services/thread-manager.js';
import type { HonoEnv } from '../types/hono-env.js';
import { resolveGitFilesIndexed } from '../utils/git-files.js';
import { requirePickerPath, requireProjectPath, validateBrowseRoot } from '../utils/path-scope.js';
import { errorStatus, resultToResponse } from '../utils/result-response.js';
import { ensureThreadCwd } from '../utils/route-helpers.js';
import { parseJsonBody } from '../validation/request.js';

const app = new Hono<HonoEnv>();

/** Return 400 response if value is missing */
function checkRequired(value: string | undefined, label = 'path'): string | Response {
  if (!value) {
    return new Response(JSON.stringify({ error: `${label} is required` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return value;
}

/** The `?path=` directory, when it belongs to one of the caller's projects; else the refusal. */
async function projectPathFrom(c: Context<HonoEnv>): Promise<string | Response> {
  const dirPath = checkRequired(c.req.query('path'), 'path query parameter');
  if (dirPath instanceof Response) return dirPath;
  return (await requireProjectPath(dirPath, c.get('userId'))) ?? dirPath;
}

// List drives (Windows) or root dirs
app.get('/roots', (c) => {
  try {
    const drives: string[] = [];
    for (let i = 65; i <= 90; i++) {
      const letter = String.fromCharCode(i);
      const drive = `${letter}:\\`;
      try {
        readdirSync(drive);
        drives.push(drive);
      } catch {
        // drive doesn't exist or isn't accessible
      }
    }
    return c.json({ roots: drives, home: homedir() });
  } catch {
    return c.json({ error: 'Failed to list drive roots' }, 500);
  }
});

// List subdirectories of a given path
app.get('/list', async (c) => {
  const dirPathOrRes = checkRequired(c.req.query('path'), 'path query parameter');
  if (dirPathOrRes instanceof Response) return dirPathOrRes;
  const dirPath = dirPathOrRes;

  const denied = await requirePickerPath(dirPath);
  if (denied) return denied;
  if (!existsSync(normalize(resolve(dirPath)))) {
    return c.json({ error: 'Directory does not exist' }, 404);
  }

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    const dirs = entries
      .filter((e) => {
        if (!e.isDirectory()) return false;
        if (
          e.name.startsWith('.') ||
          e.name === 'node_modules' ||
          e.name === '$Recycle.Bin' ||
          e.name === 'System Volume Information'
        )
          return false;
        return true;
      })
      .map((e) => ({
        name: e.name,
        path: join(dirPath, e.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const parsed = parsePath(dirPath);
    const parent = parsed.dir || null;

    return c.json({ path: dirPath, parent, dirs });
  } catch {
    const parsed = parsePath(dirPath);
    const parent = parsed.dir || null;
    return c.json({ path: dirPath, parent, dirs: [], error: 'Failed to read directory' });
  }
});

const allowRootBody = z.object({ path: z.string().min(1) });

/** The folders outside $HOME the picker may open, with where each was set. */
function allowedRootsBody() {
  return { roots: listBrowseRoots(), home: homedir() };
}

// The folders outside $HOME the picker may open on this runner.
app.get('/allowed-roots', (c) => c.json(allowedRootsBody()));

// Allow the picker to open a folder outside $HOME (saved on this machine).
app.post('/allowed-roots', async (c) => {
  const body = await parseJsonBody(c, allowRootBody);
  if (body.isErr()) return resultToResponse(c, body);
  const checked = validateBrowseRoot(body.value.path);
  if (!checked.ok) {
    return c.json(
      {
        error: `This folder cannot be allowed (${checked.reason})`,
        code: `root-${checked.reason}`,
      },
      400,
    );
  }
  saveBrowseRoot(checked.path);
  log.info('Allowed browse root', { namespace: 'browse', root: checked.path });
  return c.json({ ...allowedRootsBody(), added: checked.path });
});

// Stop allowing a saved folder (`?path=`). Folders from FUNNY_BROWSE_ROOTS stay.
app.delete('/allowed-roots', (c) => {
  const path = c.req.query('path');
  if (!path) return c.json({ error: 'path query parameter is required' }, 400);
  if (listBrowseRoots().some((r) => r.path === path && r.source === 'env')) {
    return c.json(
      { error: 'This folder is set in FUNNY_BROWSE_ROOTS on the runner', code: 'root-from-env' },
      400,
    );
  }
  if (!removeBrowseRoot(path)) return c.json({ error: 'Folder not allowed' }, 404);
  log.info('Removed browse root', { namespace: 'browse', root: path });
  return c.json(allowedRootsBody());
});

// Get git repo name from remote origin for a given path
app.get('/repo-name', async (c) => {
  const dirPathOrRes = checkRequired(c.req.query('path'), 'path query parameter');
  if (dirPathOrRes instanceof Response) return dirPathOrRes;
  const dirPath = dirPathOrRes;

  const denied = await requirePickerPath(dirPath);
  if (denied) return denied;

  const remoteResult = await getRemoteUrl(dirPath);
  if (remoteResult.isOk() && remoteResult.value) {
    const name = extractRepoName(remoteResult.value);
    return c.json({ name });
  }

  const folderName = dirPath.split(/[\\/]/).filter(Boolean).pop() || '';
  return c.json({ name: folderName });
});

// Get git remote origin URL for a given path
app.get('/remote-url', async (c) => {
  const dirPathOrRes = checkRequired(c.req.query('path'), 'path query parameter');
  if (dirPathOrRes instanceof Response) return dirPathOrRes;
  const dirPath = dirPathOrRes;

  const denied = await requirePickerPath(dirPath);
  if (denied) return denied;

  const remoteResult = await getRemoteUrl(dirPath);
  if (remoteResult.isOk() && remoteResult.value) {
    return c.json({ url: remoteResult.value.trim() });
  }

  return c.json({ url: null });
});

// Initialize a git repo at the given path
app.post('/git-init', async (c) => {
  const { path: dirPath } = await c.req.json<{ path: string }>();
  if (!dirPath) return c.json({ error: 'path is required' }, 400);

  // Picker scope: git-init runs during project creation, before a project
  // record exists. Constrained to $HOME (minus credential dirs).
  const denied = await requirePickerPath(dirPath);
  if (denied) return denied;

  const result = await initRepo(dirPath);
  if (result.isErr()) return resultToResponse(c, result);
  return c.json({ ok: true });
});

// Create a new directory inside a given parent path
app.post('/create-directory', async (c) => {
  const { parent, name } = await c.req.json<{ parent: string; name: string }>();
  if (!parent) return c.json({ error: 'parent is required' }, 400);
  if (!name) return c.json({ error: 'name is required' }, 400);

  // Security M7: validate directory name.
  // - Reject path separators and control characters that could break out of
  //   `parent` via `join()`.
  // - Reject `.`/`..` which are traversal primitives regardless of separator
  //   presence (e.g. `join(parent, '..')` climbs above the scope).
  // - Reject Windows-reserved device names (`CON`, `PRN`, `AUX`, `NUL`,
  //   `COM1..9`, `LPT1..9`) — a created file/dir with these names on Windows
  //   aliases a device and can be abused by a later open/read.
  // - Reject trailing `.` / trailing space which Windows silently strips,
  //   letting `"foo "` masquerade as `"foo"`.
  const unsafeDirectoryNamePattern = new RegExp(String.raw`[/\\<>:"|?*\u0000-\u001F]`);

  if (unsafeDirectoryNamePattern.test(name)) {
    return c.json({ error: 'Invalid directory name' }, 400);
  }
  if (name === '.' || name === '..') {
    return c.json({ error: 'Invalid directory name' }, 400);
  }
  if (/[. ]$/.test(name)) {
    return c.json({ error: 'Invalid directory name' }, 400);
  }
  const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
  if (WINDOWS_RESERVED.test(name)) {
    return c.json({ error: 'Invalid directory name' }, 400);
  }

  const denied = await requirePickerPath(parent);
  if (denied) return denied;

  const newPath = join(parent, name);

  if (existsSync(newPath)) {
    return c.json({ error: 'A folder with that name already exists' }, 409);
  }

  try {
    mkdirSync(newPath, { recursive: true });
    return c.json({ ok: true, path: newPath });
  } catch {
    return c.json({ error: 'Failed to create directory' }, 500);
  }
});

/**
 * Resolve `{ path }` or `{ threadId }` from the request body into an absolute
 * directory path. Returns either the resolved path (string) or a `Response`
 * to short-circuit the handler. When `threadId` is supplied, ownership is
 * verified and scratch dirs are mkdir'd on demand so the caller can rely on
 * the path existing.
 */
async function resolveBodyPath(
  body: { path?: string; threadId?: string },
  userId: string,
): Promise<string | Response> {
  if (body.threadId) {
    const thread = await tm.getThread(body.threadId);
    if (!thread || thread.userId !== userId) {
      return new Response(JSON.stringify({ error: 'Thread not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const cwdResult = await ensureThreadCwd(thread, userId);
    if (cwdResult.isErr()) {
      return new Response(JSON.stringify({ error: cwdResult.error.message }), {
        status: errorStatus(cwdResult.error),
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return cwdResult.value;
  }
  if (!body.path) {
    return new Response(JSON.stringify({ error: 'path or threadId is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const denied = await requireProjectPath(body.path, userId);
  if (denied) return denied;
  return body.path;
}

// Open directory in file explorer
app.post('/open-directory', async (c) => {
  const body = await c.req.json<{ path?: string; threadId?: string }>();
  const userId = c.get('userId');
  const resolved = await resolveBodyPath(body, userId);
  if (resolved instanceof Response) return resolved;
  const dirPath = resolved;

  // Normalize and resolve the path to its absolute form
  const normalizedPath = normalize(resolve(dirPath));

  // Validate directory exists before opening
  if (!existsSync(normalizedPath)) {
    return c.json({ error: 'Directory does not exist' }, 404);
  }

  try {
    const stat = statSync(normalizedPath);
    if (!stat.isDirectory()) {
      return c.json({ error: 'Path is not a directory' }, 400);
    }
  } catch {
    return c.json({ error: 'Cannot access directory' }, 500);
  }

  try {
    await openDirectoryOnHost(normalizedPath, platform());
    return c.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: `Failed to open directory: ${message}` }, 500);
  }
});

// Open project in editor
app.post('/open-in-editor', async (c) => {
  const { path: dirPath, editor } = await c.req.json<{ path: string; editor: string }>();
  if (!dirPath) return c.json({ error: 'path is required' }, 400);
  if (!editor) return c.json({ error: 'editor is required' }, 400);
  const userId = c.get('userId');

  const denied = await requireProjectPath(dirPath, userId);
  if (denied) return denied;

  const editorCommands = new Map(
    Object.entries({
      vscode: { cmd: 'code', args: [dirPath] },
      cursor: { cmd: 'cursor', args: [dirPath] },
      windsurf: { cmd: 'windsurf', args: [dirPath] },
      zed: { cmd: 'zed', args: [dirPath] },
      sublime: { cmd: 'subl', args: [dirPath] },
      vim:
        platform() === 'win32'
          ? { cmd: 'cmd', args: ['/c', 'start', 'cmd', '/k', 'vim', dirPath] }
          : { cmd: 'x-terminal-emulator', args: ['-e', 'vim', dirPath] },
    }),
  );

  const editorConfig = editorCommands.get(editor);
  if (!editorConfig) return c.json({ error: `Unknown editor: ${editor}` }, 400);

  try {
    Bun.spawn([editorConfig.cmd, ...editorConfig.args], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return c.json({ ok: true });
  } catch {
    return c.json({ error: 'Failed to open editor' }, 500);
  }
});

/** Simple fuzzy match: all characters of the query appear in order within the text */
function fuzzyMatch(text: string, query: string): boolean {
  let qi = 0;
  for (let ti = 0; ti < text.length && qi < query.length; ti++) {
    if (text[ti] === query[qi]) qi++;
  }
  return qi === query.length;
}

/** Extract the file name from a path */
function getFileName(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

const FILE_SEARCH_LIMIT = 100;
const FILE_BROWSE_MAX_LIMIT = 20000;

export type BrowseItem = { path: string; type: 'file' | 'folder' };

/** Score a candidate name/path against a lowercased query, or -1 for no match. */
function scoreCandidate(name: string, fullPath: string, lowerQuery: string): number {
  if (name.startsWith(lowerQuery)) return 0; // name starts with query — best match
  if (name.includes(lowerQuery)) return 1; // exact substring in name
  if (fuzzyMatch(name, lowerQuery)) return 2; // fuzzy match in name
  if (fullPath.includes(lowerQuery)) return 3; // match somewhere in the path
  if (fuzzyMatch(fullPath, lowerQuery)) return 4; // fuzzy match in full path
  return -1;
}

/** The best matches of a file search, and whether more matched than were kept. */
interface FileSearchResult {
  files: BrowseItem[];
  truncated: boolean;
}

/**
 * Scored search over a flat file list. Folders are derived from the file paths
 * and matched too, so a query like `@somedir` surfaces the directory itself as
 * a selectable item — not only the files inside it. Folders are biased slightly
 * ahead of equally-scored files so the directory the user typed isn't buried
 * under its own children.
 */
export function searchFilesAndFolders(
  allFiles: string[],
  query: string,
  limit = FILE_SEARCH_LIMIT,
): FileSearchResult {
  const lowerQuery = query.toLowerCase();
  const scored: Array<{ item: BrowseItem; score: number }> = [];

  // Derive every ancestor directory from the file list (resolveGitFiles only
  // returns files), so folders become selectable.
  const dirSet = new Set<string>();
  for (const filePath of allFiles) {
    let slash = filePath.indexOf('/');
    while (slash !== -1) {
      dirSet.add(filePath.slice(0, slash));
      slash = filePath.indexOf('/', slash + 1);
    }
  }

  for (const dirEntry of dirSet) {
    const score = scoreCandidate(
      getFileName(dirEntry).toLowerCase(),
      dirEntry.toLowerCase(),
      lowerQuery,
    );
    if (score >= 0) {
      scored.push({ item: { path: dirEntry, type: 'folder' }, score: score - 0.5 });
    }
  }

  for (const filePath of allFiles) {
    const score = scoreCandidate(
      getFileName(filePath).toLowerCase(),
      filePath.toLowerCase(),
      lowerQuery,
    );
    if (score >= 0) {
      scored.push({ item: { path: filePath, type: 'file' }, score });
    }
  }

  scored.sort((a, b) => a.score - b.score);
  const truncated = scored.length > limit;
  return { files: scored.slice(0, limit).map((s) => s.item), truncated };
}

/**
 * The paths `filter` keeps, in their listing order (the Files dock filter box:
 * substrings, globs like `*.pdf` and `!` exclusions, see
 * `@funny/shared/file-filter`). Applied to the whole listing before the limit,
 * so a match is never lost to the files that come before it. Unlike the scored
 * `query` search, it returns files only and does no fuzzy matching.
 */
export function filterFilePaths(
  allFiles: string[],
  filter: string,
  caseSensitive: boolean,
): string[] {
  const matches = createFileFilter(filter, caseSensitive);
  return matches ? allFiles.filter(matches) : allFiles;
}

/**
 * The first `limit` files when there is no query (no folders: the search
 * dialog and the Files dock). A `filter` narrows the WHOLE list before the
 * limit, so a match is never lost to files that come earlier (the Files dock's
 * filter box).
 */
function firstFiles(
  allFiles: string[],
  limit: number,
  filter: string | undefined,
  caseSensitive: boolean,
) {
  const listed = filter ? filterFilePaths(allFiles, filter, caseSensitive) : allFiles;
  const files: BrowseItem[] = listed
    .slice(0, limit)
    .map((path) => ({ path, type: 'file' as const }));
  return { files, truncated: listed.length > limit };
}

/** The `limit` query parameter, capped; the search default when absent or invalid. */
function parseFileLimit(raw: string | undefined): number {
  const limit = Number(raw);
  return Number.isFinite(limit) && limit > 0
    ? Math.min(limit, FILE_BROWSE_MAX_LIMIT)
    : FILE_SEARCH_LIMIT;
}

// List files and folders in a git repository (respects .gitignore)
app.get('/files', async (c) => {
  const dirPath = await projectPathFrom(c);
  if (dirPath instanceof Response) return dirPath;

  const query = c.req.query('query') || '';
  const requestedLimit = parseFileLimit(c.req.query('limit'));

  try {
    // Answered from the stored list when there is one (relisted in the
    // background); `refresh=1` lists the directory again first.
    const allFiles = await resolveGitFilesIndexed(dirPath, {
      refresh: c.req.query('refresh') === '1',
    });

    if (allFiles.length === 0) {
      return c.json({ files: [], truncated: false });
    }

    if (!query) {
      const filter = c.req.query('filter');
      const caseSensitive = c.req.query('caseSensitive') === '1';
      return c.json(firstFiles(allFiles, requestedLimit, filter, caseSensitive));
    }

    return c.json(searchFilesAndFolders(allFiles, query));
  } catch {
    return c.json({ files: [], truncated: false, error: 'Failed to search files' });
  }
});

// ── Symbol search routes ─────────────────────────────────────

import { indexProject, searchSymbols, isIndexing } from '../services/symbol-index-service.js';

// Search symbols in a project
app.get('/symbols', async (c) => {
  const dirPath = await projectPathFrom(c);
  if (dirPath instanceof Response) return dirPath;

  const query = c.req.query('query') || '';
  const file = c.req.query('file') || undefined;

  // If not indexed yet, trigger background indexing
  const indexing = isIndexing(dirPath);
  const result = searchSymbols(dirPath, query, file);

  if (!result.indexed && !indexing) {
    // Fire-and-forget indexing
    indexProject(dirPath).catch(() => {});
  }

  return c.json(result);
});

// Trigger symbol indexing for a project
app.post('/symbols/index', async (c) => {
  const { path: dirPath } = await c.req.json<{ path: string }>();
  if (!dirPath) return c.json({ error: 'path is required' }, 400);
  const userId = c.get('userId');

  const denied = await requireProjectPath(dirPath, userId);
  if (denied) return denied;

  // Fire-and-forget indexing
  indexProject(dirPath).catch(() => {});

  return c.json({ ok: true });
});

export default app;
