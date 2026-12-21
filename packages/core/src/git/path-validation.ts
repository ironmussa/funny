import { accessSync, realpathSync } from 'fs';
import { access } from 'fs/promises';
import { homedir } from 'os';
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'path';

import { badRequest, forbidden, type DomainError } from '@funny/shared/errors';
import { ok, err, type Result, ResultAsync } from 'neverthrow';

/**
 * Validates that a path exists and is accessible (async).
 * Returns ResultAsync<string, DomainError>.
 */
export function validatePath(path: string): ResultAsync<string, DomainError> {
  if (!isAbsolute(path)) {
    return new ResultAsync(Promise.resolve(err(badRequest(`Path must be absolute: ${path}`))));
  }

  return ResultAsync.fromPromise(
    access(path).then(() => resolve(path)),
    () => badRequest(`Path does not exist or is not accessible: ${path}`),
  );
}

/**
 * Validates that a path exists and is accessible (sync).
 * Kept as throw-based for startup operations.
 * @throws Error if path is not absolute or doesn't exist
 */
export function validatePathSync(path: string): string {
  if (!isAbsolute(path)) {
    throw new Error(`Path must be absolute: ${path}`);
  }

  try {
    accessSync(path);
    return resolve(path);
  } catch {
    throw new Error(`Path does not exist or is not accessible: ${path}`);
  }
}

/**
 * Safely checks if a path exists without throwing
 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * True when `target` is `base` itself or a descendant of it. Both paths must
 * already be absolute + normalized (and, for symlink safety, canonicalized).
 * Compares against `base + sep` so a sibling that merely shares a prefix
 * (`/a/proj-secrets` vs `/a/proj`) is NOT considered inside.
 */
export function isPathUnder(target: string, base: string): boolean {
  if (target === base) return true;
  const prefix = base.endsWith(sep) ? base : base + sep;
  return target.startsWith(prefix);
}

export interface ContainmentOptions {
  /**
   * When true (default) the final path component is resolved too, so a
   * symlink whose TARGET lies outside the base is rejected. Use this for any
   * caller that reads file content. Set to false for git operations that act
   * on the link itself (stage/unstage/revert), where only the parent
   * directories must stay inside the base.
   */
  followFinalSymlink?: boolean;
}

/**
 * Whether the absolute path `target` stays inside `basePath`, both lexically
 * and after resolving symlinks (realpath of the nearest existing ancestor).
 */
export function isContainedPath(
  basePath: string,
  target: string,
  options: ContainmentOptions = {},
): boolean {
  const resolvedBase = resolve(basePath);
  const resolvedTarget = resolve(target);
  if (!isPathUnder(resolvedTarget, resolvedBase)) return false;
  const realBase = projectPathRealpathOrAnchor(resolvedBase);
  const realTarget =
    options.followFinalSymlink === false && resolvedTarget !== resolvedBase
      ? join(projectPathRealpathOrAnchor(dirname(resolvedTarget)), basename(resolvedTarget))
      : projectPathRealpathOrAnchor(resolvedTarget);
  return isPathUnder(realTarget, realBase);
}

/** Inputs typed as strings can still arrive as anything from an untyped caller. */
function isString<T>(value: T): value is T & string {
  return typeof value === 'string';
}

/**
 * Sanitizes a path to prevent directory traversal attacks.
 * Rejects paths that escape `basePath` lexically (including sibling
 * directories that merely share a name prefix) or through a symlinked parent
 * directory. By default the final component is NOT followed, because git
 * operations (stage/unstage/revert) act on a symlink itself, not its target.
 * Returns the lexically-resolved path on success.
 */
export function sanitizePath(
  basePath: string,
  userPath: string,
  options: ContainmentOptions = { followFinalSymlink: false },
): Result<string, DomainError> {
  if (!isString(userPath) || userPath.includes('\0')) {
    return err(forbidden('Path traversal detected'));
  }
  const resolvedBase = resolve(basePath);
  const normalized = resolve(resolvedBase, userPath);

  if (!isContainedPath(resolvedBase, normalized, options)) {
    return err(forbidden('Path traversal detected'));
  }

  return ok(normalized);
}

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;

/**
 * Validate a user-supplied file path that will be handed to git or read from
 * disk relative to the repository `cwd`, and return it as a cwd-relative path.
 *
 * - Relative paths must not contain `..` segments and must not be empty.
 * - Absolute paths are accepted only when they point inside `cwd` (clients
 *   send the absolute path of a file the agent edited); they are converted to
 *   a cwd-relative path. Anything else (`/etc/passwd`) is rejected.
 * - The final location, following symlinks, must stay inside `cwd`.
 */
export function resolveRepoRelativePath(
  cwd: string,
  userPath: string,
  options: ContainmentOptions = { followFinalSymlink: true },
): Result<string, DomainError> {
  if (!isString(userPath) || userPath.length === 0) {
    return err(badRequest('File path must be a non-empty string'));
  }
  if (userPath.includes('\0')) {
    return err(badRequest('File path contains a null byte'));
  }
  const resolvedCwd = resolve(cwd);
  let rel = userPath;
  if (isAbsolute(userPath) || WINDOWS_ABSOLUTE.test(userPath)) {
    const abs = resolve(userPath);
    if (isPathUnder(abs, resolvedCwd)) {
      rel = relative(resolvedCwd, abs);
    } else {
      // The client may send the canonical path while cwd is reached through a
      // symlink (or vice versa) — compare canonical forms before giving up.
      const realCwd = projectPathRealpathOrAnchor(resolvedCwd);
      const realAbs = projectPathRealpathOrAnchor(abs);
      if (!isPathUnder(realAbs, realCwd)) {
        return err(forbidden(`File path is outside the working directory: ${userPath}`));
      }
      rel = relative(realCwd, realAbs);
    }
    if (rel.length === 0) {
      return err(badRequest('File path must point inside the working directory'));
    }
  }
  if (rel.split(/[\\/]/).includes('..')) {
    return err(forbidden('File path must not contain ".." segments'));
  }
  if (!isContainedPath(resolvedCwd, resolve(resolvedCwd, rel), options)) {
    return err(forbidden(`File path is outside the working directory: ${userPath}`));
  }
  return ok(rel);
}

// ── Project-root containment (security HI-3) ────────────────
//
// A project root, once registered, becomes the trusted scope for
// file/index/search/agent-spawn access on whichever host actually holds the
// files. These guards stop an authenticated user from registering `/etc`,
// system repos, or another tree as their project.
//
// Restricted deployments check containment against the CURRENT process's `$HOME`
// (plus `FUNNY_PROJECT_ROOT`). That means this MUST run on the host that owns
// the filesystem — the runner in team mode, or the server in single-node mode.
// Running it on the server for a path that lives on a remote runner always
// rejects (the server's $HOME is unrelated), so callers in team mode delegate
// creation to the runner, which calls this against its own $HOME.

/** Unix-style absolute paths that must never become a project root. */
const PROJECT_BLOCKED_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/run',
  '/boot',
  '/var',
  '/usr',
  '/lib',
  '/lib64',
  '/sbin',
  '/bin',
  '/srv',
  '/opt/funny', // app's own install dir; never register itself
];

// Root-run containers may keep repositories under /root. The server can only
// check the path lexically; ownership is checked on the runner below.
function isRestrictedRootHome(path: string): boolean {
  return (
    path === '/root' ||
    ['.ssh', '.aws', '.gnupg', '.kube', '.config/gcloud', '.docker'].some((dir) =>
      isUnderPath(path, '/root/' + dir),
    )
  );
}

/** Windows-style system roots that must never become a project root. */
const PROJECT_BLOCKED_WINDOWS_PREFIXES = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\$Recycle.Bin',
  'C:\\System Volume Information',
];

/**
 * Realpath the deepest existing ancestor of `target`, then re-append the
 * not-yet-created trailing segments. Lets us resolve symlinks for a path that
 * doesn't fully exist yet (e.g. a clone destination) without throwing.
 */
function projectPathRealpathOrAnchor(target: string): string {
  let current = resolve(target);
  const missing: string[] = [];
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(current);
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

function isUnderPath(target: string, scope: string): boolean {
  return isPathUnder(target, resolve(scope));
}

function isUnderPathCaseInsensitive(target: string, scope: string): boolean {
  const t = target.toLowerCase();
  const s = resolve(scope).toLowerCase();
  return t === s || t.startsWith(s + sep);
}

/**
 * Lexical-only guards for a project root path — cheap checks that apply even
 * when the filesystem is not reachable (e.g. validating before a clone, or on
 * a host that does not hold the files). Returns the lexically-resolved path.
 */
export function validateProjectPathLexical(rawPath: string): Result<string, DomainError> {
  if (!isString(rawPath) || rawPath.length === 0) {
    return err(badRequest('Project path must be a non-empty string'));
  }
  if (rawPath.startsWith('-')) {
    return err(badRequest('Project path must not start with "-"'));
  }
  if (rawPath.includes('\0')) {
    return err(badRequest('Project path contains a null byte'));
  }
  if (!isAbsolute(rawPath)) {
    return err(badRequest('Project path must be absolute'));
  }
  if (rawPath.split(/[\\/]/).includes('..')) {
    return err(badRequest('Project path must not contain ".." segments'));
  }

  const lexical = resolve(rawPath);
  if (isRestrictedRootHome(lexical)) {
    return err(badRequest('Project path is in a restricted system directory: /root'));
  }

  // Cross-platform: reject Unix system prefixes regardless of platform.
  for (const prefix of PROJECT_BLOCKED_PREFIXES) {
    if (lexical === prefix || lexical.startsWith(prefix + '/')) {
      return err(badRequest(`Project path is in a restricted system directory: ${prefix}`));
    }
  }
  for (const prefix of PROJECT_BLOCKED_WINDOWS_PREFIXES) {
    if (isUnderPathCaseInsensitive(lexical, prefix)) {
      return err(badRequest(`Project path is in a restricted system directory: ${prefix}`));
    }
  }

  return ok(lexical);
}

/**
 * Only an entirely local deployment defaults to unrestricted project locations.
 * Operators can explicitly select a policy on the filesystem-owning process;
 * request bodies and headers must never select it. Unknown values fail closed.
 */
export function resolveProjectPathPolicy(
  env: Record<string, string | undefined> = process.env,
): 'local' | 'restricted' {
  const configured = env.FUNNY_PROJECT_PATH_POLICY?.trim().toLowerCase();
  if (configured) return configured === 'local' ? 'local' : 'restricted';
  // Preserve an operator's existing allowlist even on a loopback deployment.
  if (env.FUNNY_PROJECT_ROOT?.trim()) return 'restricted';
  const authMode = env.AUTH_MODE?.trim().toLowerCase();
  if (authMode && authMode !== 'local') return 'restricted';

  const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  if (env.HOST && !loopbackHosts.has(env.HOST.trim().toLowerCase())) return 'restricted';
  if (env.TEAM_SERVER_URL) {
    try {
      const url = new URL(env.TEAM_SERVER_URL);
      if (!['http:', 'https:'].includes(url.protocol) || !loopbackHosts.has(url.hostname)) {
        return 'restricted';
      }
    } catch {
      return 'restricted';
    }
  }
  return 'local';
}

/**
 * Filesystem-aware containment: realpath the path (following symlinks),
 * re-check system prefixes against the realpath. Restricted deployments also
 * require `$HOME` or `FUNNY_PROJECT_ROOT` (comma-separated); local deployments
 * allow repositories on other disks and mounts. Returns the resolved realpath.
 *
 * MUST run on the host that owns the filesystem (see module note above).
 */
export function validateProjectRootContainment(rawPath: string): Result<string, DomainError> {
  const real = projectPathRealpathOrAnchor(rawPath);
  if (
    isRestrictedRootHome(real) ||
    (isUnderPath(real, '/root') && projectPathRealpathOrAnchor(homedir()) !== '/root')
  ) {
    return err(badRequest('Project path resolves to a restricted system directory: /root'));
  }

  // Re-check prefixes against the realpath — a symlink at /home/user/sneaky
  // pointing to /etc would otherwise still slip through.
  for (const prefix of PROJECT_BLOCKED_PREFIXES) {
    if (real === prefix || real.startsWith(prefix + '/')) {
      return err(badRequest(`Project path resolves to a restricted system directory: ${prefix}`));
    }
  }
  for (const prefix of PROJECT_BLOCKED_WINDOWS_PREFIXES) {
    if (isUnderPathCaseInsensitive(real, prefix)) {
      return err(badRequest(`Project path resolves to a restricted system directory: ${prefix}`));
    }
  }

  if (resolveProjectPathPolicy() === 'local') return ok(real);

  const allowedRoots: string[] = [projectPathRealpathOrAnchor(homedir())];
  const extraRoots = process.env.FUNNY_PROJECT_ROOT;
  if (extraRoots) {
    for (const r of extraRoots
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)) {
      allowedRoots.push(projectPathRealpathOrAnchor(r));
    }
  }
  const allowed = allowedRoots.some((root) => isUnderPath(real, root));
  if (!allowed) {
    return err(
      badRequest(
        `Project path must live under $HOME (or a path in FUNNY_PROJECT_ROOT). Path resolves to: ${real}`,
      ),
    );
  }
  return ok(real);
}

/**
 * Full project-root validation: lexical guards followed by filesystem
 * containment. Returns the resolved realpath on success. Use on the host that
 * owns the files (the runner in team mode).
 */
export function validateProjectRootPath(rawPath: string): Result<string, DomainError> {
  return validateProjectPathLexical(rawPath).andThen(() => validateProjectRootContainment(rawPath));
}
