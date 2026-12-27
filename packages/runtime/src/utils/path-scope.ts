/**
 * Path authorization helpers for HTTP routes.
 *
 * Two scopes are enforced:
 *
 *   - **Project scope**: the path must resolve inside one of the caller's
 *     registered projects (or the project's worktree base). Used for
 *     endpoints that act on repository contents.
 *
 *   - **Picker scope**: the path may be anywhere the user might plausibly
 *     browse to pick a folder to turn into a new project. We allow the
 *     user's home directory and Windows drive roots, and reject sensitive
 *     system directories plus traversal sequences. This is deliberately
 *     wider than project scope because the UI uses these endpoints before
 *     any project exists.
 */
import { realpathSync, statSync } from 'fs';
import { realpath } from 'node:fs/promises';
import { homedir, platform } from 'os';
import { basename, dirname, isAbsolute, normalize, parse as parsePath, resolve, sep } from 'path';

import { getWorktreeBasePaths } from '@funny/core/git';

import { log } from '../lib/logger.js';
import { listBrowseRoots } from '../services/browse-roots-store.js';
import { getServices } from '../services/service-registry.js';

/**
 * Security HI-2: resolve a path through realpath so symlinks cannot escape
 * the picker / project scope. If the target itself doesn't exist (common for
 * "about to create a directory" cases), walk up to the deepest existing
 * ancestor, realpath that, then re-attach the missing tail lexically.
 *
 * The lexical fallback for the missing tail is safe because the user can't
 * traverse through a non-existent component, so any symlink shenanigans must
 * live in the existing ancestor chain — which we DO realpath.
 *
 * Pure function; never throws; never returns undefined.
 */
function realpathOrAnchor(target: string): string {
  let current = normalize(resolve(target));
  const missing: string[] = [];
  // Walk up until realpath succeeds OR we hit the filesystem root.
  // Capped at 64 iterations as a defense against pathological loops.
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(current);
      return missing.length === 0 ? real : resolve(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target); // hit root, give up
      missing.push(basename(current));
      current = parent;
    }
  }
  return resolve(target);
}

/** Async variant of `realpathOrAnchor` so HTTP route checks never block the event loop on slow mounts. */
async function realpathOrAnchorAsync(target: string): Promise<string> {
  let current = normalize(resolve(target));
  const missing: string[] = [];
  for (let i = 0; i < 64; i++) {
    try {
      const real = await realpath(current);
      return missing.length === 0 ? real : resolve(real, ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      missing.push(basename(current));
      current = parent;
    }
  }
  return resolve(target);
}

/** Directories that must never be listed or acted on via browse/file routes. */
const BLOCKED_PREFIXES = ['/etc', '/proc', '/sys', '/dev', '/run', '/boot', '/root', '/var'];

/** Credential/secret directory names that shouldn't be browsed even under $HOME. */
const BLOCKED_HOME_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.config/gcloud', '.docker']);

/**
 * Windows system roots that must never be enumerated by the picker. Without
 * this list a logged-in user can list `C:\Windows`, `C:\Program Files`, etc.,
 * leaking host configuration (Security M6). Matched case-insensitively.
 */
const BLOCKED_WINDOWS_PREFIXES = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\$Recycle.Bin',
  'C:\\System Volume Information',
];

function isUnderCaseInsensitive(normalizedTarget: string, scope: string): boolean {
  const t = normalizedTarget.toLowerCase();
  const s = normalize(resolve(scope)).toLowerCase();
  return t === s || t.startsWith(s + sep);
}

/**
 * True if `normalizedTarget` is `scope` or a descendant of `scope`.
 * Uses `path + sep` to prevent sibling-prefix matches (e.g. `/a/bc` under `/a/b`).
 */
function isUnder(normalizedTarget: string, scope: string): boolean {
  const normScope = normalize(resolve(scope));
  return normalizedTarget === normScope || normalizedTarget.startsWith(normScope + sep);
}

/**
 * True if `target` is `scope` or lies inside it. Resolves both paths first, so
 * callers may pass raw (non-normalized) paths. Sibling prefixes never match.
 */
export function isPathWithin(target: string, scope: string): boolean {
  return isUnder(normalize(resolve(target)), scope);
}

function deny(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * 403 if `path` contains `..`, resolves outside the runner's $HOME (Unix) or
 * a drive root (Windows), or points at a credential directory.
 *
 * Picker scope is deliberately wider than project scope because the UI calls
 * these endpoints before any project exists. Callers that read/write repo
 * contents must use {@link requireProjectPath}.
 */
export async function requirePickerPath(path: string): Promise<Response | null> {
  if (path.includes('..')) return deny(400, 'Path traversal not allowed');

  // Security HI-2: check containment against the realpath, not just the
  // lexical resolve. Without this, a symlink in $HOME whose target is /etc
  // (or /home/otheruser) passes the lexical check and the route's
  // `readdirSync` then follows the symlink and enumerates the system dir.
  // The lexical resolve stays for `..` detection and Windows-root validation
  // (which must run BEFORE realpath because Windows realpath behaves
  // differently). The realpath check runs after.
  const lexicalTarget = normalize(resolve(path));
  const realTarget = await realpathOrAnchorAsync(path);

  if (platform() === 'win32') {
    if (!/^[a-z]:[\\/]/i.test(lexicalTarget)) return deny(403, 'Access denied');
    for (const prefix of BLOCKED_WINDOWS_PREFIXES) {
      if (
        isUnderCaseInsensitive(lexicalTarget, prefix) ||
        isUnderCaseInsensitive(realTarget, prefix)
      ) {
        log.warn('Blocked browse request for Windows system dir', {
          namespace: 'browse',
          path: lexicalTarget,
          realPath: realTarget,
        });
        return deny(403, 'Access denied');
      }
    }
    return null;
  }

  const home = normalize(resolve(homedir()));
  const realHome = await realpathOrAnchorAsync(home);
  const roots = allowedBrowseRoots(home);

  // Must live under $HOME or an allowed root. The REALPATH decides (also
  // realpath'd $HOME, in case the user's home is itself a symlink, e.g.
  // /home/user → /Users/user on macOS): a lexical path in $HOME whose
  // realpath leaves it (a $HOME symlink → /etc) is a symlink escape.
  const inHome = isUnder(realTarget, realHome);
  const viaRoot = !inHome && roots.some((root) => isUnder(realTarget, root));
  if (!inHome && !viaRoot) {
    const lexicallyInside =
      isUnder(lexicalTarget, home) || roots.some((root) => isUnder(lexicalTarget, root));
    if (lexicallyInside) {
      log.warn('Blocked browse request: symlink escape from $HOME', {
        namespace: 'browse',
        path: lexicalTarget,
        realPath: realTarget,
      });
      return deny(403, 'Access denied');
    }
    log.warn('Blocked browse request outside $HOME', {
      namespace: 'browse',
      path: lexicalTarget,
      realPath: realTarget,
    });
    // A system directory, or a folder holding $HOME, could never be allowed:
    // no `outside-home` code, so the picker does not offer it.
    const allowable =
      !blockedPrefixOf([lexicalTarget, realTarget], home, realHome) &&
      validateBrowseRoot(realTarget).ok;
    return allowable ? outsideHome(lexicalTarget, home) : deny(403, 'Access denied');
  }

  // Even inside $HOME, block credential/secret directories — check both
  // forms so a symlink can't masquerade. Inside an allowed root, any path
  // through a credential directory name is refused.
  if (
    (await isCredentialPath(lexicalTarget, realTarget, home)) ||
    (viaRoot && (hasCredentialSegment(realTarget) || hasCredentialSegment(lexicalTarget)))
  ) {
    log.warn('Blocked browse request for credential dir', {
      namespace: 'browse',
      path: lexicalTarget,
      realPath: realTarget,
    });
    return deny(403, 'Access denied');
  }

  // Defensive: BLOCKED_PREFIXES catches leftover edge cases (e.g. symlinks
  // in $HOME that resolve to /etc). Apply against the realpath since a
  // lexical /home/user/sneaky doesn't start with /etc.
  const prefix = blockedPrefixOf([lexicalTarget, realTarget], home, realHome);
  if (prefix) {
    log.warn('Blocked browse request for system dir', {
      namespace: 'browse',
      path: lexicalTarget,
      realPath: realTarget,
      prefix,
    });
    return deny(403, 'Access denied');
  }
  return null;
}

async function isCredentialPath(
  lexicalTarget: string,
  realTarget: string,
  home: string,
): Promise<boolean> {
  for (const dir of BLOCKED_HOME_DIRS) {
    const credPath = normalize(resolve(home, dir));
    const realCredPath = await realpathOrAnchorAsync(credPath);
    if (
      isUnder(lexicalTarget, credPath) ||
      isUnder(realTarget, credPath) ||
      isUnder(realTarget, realCredPath)
    ) {
      return true;
    }
  }
  return false;
}

/** True when a component of `path` is a credential directory name (`.ssh`, `.config/gcloud`…). */
function hasCredentialSegment(path: string): boolean {
  const parts = path.split(sep).filter(Boolean);
  return [...BLOCKED_HOME_DIRS].some((dir) => {
    const dirParts = dir.split('/');
    return parts.some((_, i) => dirParts.every((d, j) => parts[i + j] === d));
  });
}

/** The system prefix one of `paths` is in, or null. */
function blockedPrefixOf(paths: string[], home: string, realHome: string): string | null {
  for (const p of BLOCKED_PREFIXES) {
    // Containers may run as root. Its own home is a valid picker scope;
    // containment and credential-directory checks above still apply.
    if (p === '/root' && home === p && realHome === p) continue;
    if (paths.some((path) => path === p || path.startsWith(p + '/'))) return p;
  }
  return null;
}

/**
 * The 403 for a folder outside the runner's $HOME (and every allowed root):
 * `code: 'outside-home'` lets the folder picker offer to allow the folder.
 */
function outsideHome(path: string, home: string): Response {
  return new Response(
    JSON.stringify({
      error: `${path} is outside your home folder (${home})`,
      code: 'outside-home',
      path,
      home,
    }),
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}

/** Why a folder cannot be an allowed browse root. */
export type BrowseRootRefusal =
  | 'not-absolute'
  | 'traversal'
  | 'not-found'
  | 'not-directory'
  | 'inside-home'
  | 'too-broad'
  | 'blocked';

/**
 * Whether `path` may become a folder the picker opens outside $HOME, and its
 * realpath when it may. Refused: relative paths, `..`, missing folders, a
 * folder already in $HOME, `/` and any folder holding $HOME or a system
 * directory (too broad), system directories, and credential directories.
 */
export function validateBrowseRoot(
  path: string,
): { ok: true; path: string } | { ok: false; reason: BrowseRootRefusal } {
  if (path.includes('..')) return { ok: false, reason: 'traversal' };
  if (!isAbsolute(path)) return { ok: false, reason: 'not-absolute' };
  let real: string;
  try {
    real = realpathSync(normalize(path));
  } catch {
    return { ok: false, reason: 'not-found' };
  }
  try {
    if (!statSync(real).isDirectory()) return { ok: false, reason: 'not-directory' };
  } catch {
    return { ok: false, reason: 'not-found' };
  }
  const home = normalize(resolve(homedir()));
  const realHome = realpathOrAnchor(home);
  if (isUnder(real, realHome)) return { ok: false, reason: 'inside-home' };
  if (
    blockedPrefixOf([real], home, realHome) ||
    BLOCKED_WINDOWS_PREFIXES.some((p) => isUnderCaseInsensitive(real, p)) ||
    hasCredentialSegment(real)
  ) {
    return { ok: false, reason: 'blocked' };
  }
  const holds = (inner: string) => isUnder(normalize(resolve(inner)), real);
  if (
    real === parsePath(real).root ||
    holds(realHome) ||
    BLOCKED_PREFIXES.some(holds) ||
    BLOCKED_WINDOWS_PREFIXES.some((p) => isUnderCaseInsensitive(p, real))
  ) {
    return { ok: false, reason: 'too-broad' };
  }
  return { ok: true, path: real };
}

/** The configured roots that pass {@link validateBrowseRoot}, as realpaths. */
function allowedBrowseRoots(home: string): string[] {
  const roots: string[] = [];
  for (const root of listBrowseRoots()) {
    const checked = validateBrowseRoot(root.path);
    if (checked.ok) roots.push(checked.path);
    else
      log.warn('Ignoring browse root', {
        namespace: 'browse',
        root: root.path,
        source: root.source,
        reason: checked.reason,
        home,
      });
  }
  return roots;
}

/**
 * True when the target is inside the project or one of its worktree bases,
 * both lexically and after resolving symlinks.
 */
async function isInProjectScope(
  lexicalTarget: string,
  realTarget: string,
  base: string,
): Promise<boolean> {
  const projectPath = normalize(resolve(base));
  const scopes = [projectPath, ...getWorktreeBasePaths(projectPath).map((p) => normalize(p))];
  for (const scope of scopes) {
    // Check lexical containment first so non-matching projects skip realpath I/O completely.
    if (!isUnder(lexicalTarget, scope)) continue;
    if (isUnder(realTarget, await realpathOrAnchorAsync(scope))) return true;
  }
  return false;
}

/**
 * 403 if `path` is not inside one of the caller's registered projects or
 * their worktree base. Use for endpoints that read/write repository contents.
 */
export async function requireProjectPath(path: string, userId: string): Promise<Response | null> {
  if (path.includes('..')) {
    return new Response(JSON.stringify({ error: 'Path traversal not allowed' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  // Security HI-2: same symlink-escape defense as `requirePickerPath`.
  // A user can create a symlink inside their project (`ln -s /etc proj/sneaky`)
  // then call file/git endpoints on `proj/sneaky/passwd` — without realpath
  // the lexical check passes because the path starts with the project dir.
  const lexicalTarget = normalize(resolve(path));
  const realTarget = await realpathOrAnchorAsync(path);
  const projects = await getServices().projects.listProjects(userId);
  for (const project of projects) {
    // For owned projects this is the project's path; for shared (collaborator)
    // projects the caller works out of their OWN `localPath`, so authorize both.
    const bases = [project.path, project.localPath].filter((b): b is string => !!b);
    for (const base of bases) {
      if (await isInProjectScope(lexicalTarget, realTarget, base)) return null;
    }
  }

  log.warn('Rejected path outside user projects', {
    namespace: 'browse',
    userId,
    path: lexicalTarget,
    realPath: realTarget,
  });
  return new Response(
    JSON.stringify({ error: 'Access denied: path is outside allowed directories' }),
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}
