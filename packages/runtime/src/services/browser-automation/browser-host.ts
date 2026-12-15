/**
 * One headless Chromium per user profile, one tab per browser session.
 *
 * Chromium locks a `--user-data-dir` to a single process, so a persistent
 * profile (logins that survive across sessions) can only be shared by tabs of
 * the same process. The host owns that process and a Playwright connection to
 * it (`connectOverCDP`). Tabs are created through Playwright — the default
 * context for persistent sessions, a fresh `newContext()` for ephemeral ones —
 * and each tab's CDP target id lets the panel's `ChromeSession` attach to the
 * same page for screencast and input.
 */

import { execFile, spawn, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { promisify } from 'util';

import { parseStoredJson } from '@funny/shared/json-validation';
import { buildChildEnv } from '@funny/shared/lib/child-env';
import { ResultAsync } from 'neverthrow';
import type { Browser, BrowserContext, Page } from 'playwright';
import { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import type { BrowserHostLike } from './embedded-browser-host.js';
import { reclaimOrphanedProfile } from './profile-lock.js';
import { profileChromeMajor, profileDowngradeMessage } from './profile-version.js';
import {
  chromeMajorFromInstallEntries,
  parseChromeMajor,
  regularChromeUserAgent,
} from './user-agent.js';

const NS = 'browser-host';
const SPAWN_TIMEOUT_MS = 30_000;
/** Longest wait for Playwright to disconnect before Chromium is stopped anyway. */
const DISCONNECT_TIMEOUT_MS = 2_000;
/**
 * Longest wait for a stopped Chromium to exit. Windows can keep a terminated
 * process for over a minute on a loaded machine, and no further kill helps.
 */
const EXIT_TIMEOUT_MS = 5_000;
const execFileAsync = promisify(execFile);

export type BrowserProfileKind = 'persistent' | 'ephemeral';

/** Chromium's `Default/Preferences`: only `profile` is read; every other key is kept as is. */
const chromePreferencesSchema = z
  .object({
    profile: z
      .object({ exit_type: z.string().optional(), exited_cleanly: z.boolean().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Chromium is stopped abruptly whenever the runner restarts, so the profile
 * records a crash and the next launch restores every tab of the last run.
 * Those tabs belong to no session: the panel never shows them, Stop cannot
 * close them, and a restored video plays sound on the runner host. Drop the
 * saved tabs and mark the last exit clean. Cookies and logins stay.
 */
async function forgetLastSession(profileDir: string): Promise<void> {
  const defaultDir = join(profileDir, 'Default');
  await rm(join(defaultDir, 'Sessions'), { recursive: true, force: true }).catch(() => {});
  const prefsPath = join(defaultDir, 'Preferences');
  try {
    const parsed = parseStoredJson(
      chromePreferencesSchema,
      await readFile(prefsPath, 'utf8'),
      'Chromium profile preferences',
    );
    if (!parsed.ok) return;
    const prefs = parsed.value;
    prefs.profile = { ...prefs.profile, exit_type: 'Normal', exited_cleanly: true };
    await writeFile(prefsPath, JSON.stringify(prefs), { mode: 0o600 });
  } catch {
    /* new profile, or unreadable preferences: nothing to restore */
  }
}

/** Close any page Chromium opened on its own at launch, keeping one blank tab. */
async function closeLeftoverPages(browser: Browser): Promise<void> {
  const pages = browser.contexts()[0]?.pages() ?? [];
  let keptBlank = false;
  const leftovers = pages.filter((page) => {
    if (!keptBlank && page.url() === 'about:blank') {
      keptBlank = true;
      return false;
    }
    return true;
  });
  if (leftovers.length > 0) {
    log.warn('Closing pages left over from the last Chromium run', {
      namespace: NS,
      count: leftovers.length,
    });
  }
  await Promise.all(leftovers.map((page) => page.close().catch(() => {})));
}

export async function targetIdOf(context: BrowserContext, page: Page): Promise<string> {
  const cdp = await context.newCDPSession(page);
  try {
    const info = await cdp.send('Target.getTargetInfo');
    return info.targetInfo.targetId;
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export interface BrowserTab {
  page: Page;
  /** CDP target id — what `ChromeSession({ targetId })` attaches to. */
  targetId: string;
  /** Ephemeral tabs own their context and dispose it on close. */
  ephemeralContext: BrowserContext | null;
}

export interface BrowserHostOptions {
  binary: string;
  profileDir: string;
  port: number;
  windowWidth: number;
  windowHeight: number;
  /** Called once when the Chromium process exits for any reason. */
  onExit: (detail: string) => void;
}

/** Whether `work` settled within `ms`. Never rejects. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = work.then(
    () => true,
    () => true,
  );
  const inTime = await Promise.race([settled, deadline]);
  clearTimeout(timer);
  return inTime;
}

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

/** Directory of a user's persistent browser profile on this runner. */
export function profileDirFor(userId: string): string {
  const safe = userId.replace(/[^A-Za-z0-9_-]/g, '_') || 'anonymous';
  return join(DATA_DIR, 'browser-profiles', safe, 'default');
}

/**
 * Resolve the Chromium binary path with a fallback when Playwright's reported
 * path doesn't exist on disk. Common case: `chromium.executablePath()` returns
 * a path inside VSCode's flatpak cache when funny is launched from VSCode's
 * integrated terminal — that path is invisible to the runner outside the
 * sandbox.
 *
 * Second common case: Playwright was upgraded and expects a newer
 * `chromium-N` revision than the one installed. The older revision works,
 * except on a profile a newer Chromium already wrote: `BrowserHost.launch`
 * refuses that case (`profile-version.ts`) instead of letting it crash.
 *
 * Fallback strategy: scan the browsers directory Playwright reported, then
 * `$PLAYWRIGHT_BROWSERS_PATH`, then the platform's default cache
 * (`%LOCALAPPDATA%\ms-playwright`, `~/Library/Caches/ms-playwright`,
 * `~/.cache/ms-playwright`) for `chromium-N` subdirs and return the newest
 * binary that actually exists.
 */
export async function resolveChromiumBinary(): Promise<string> {
  const { chromium } = await import('playwright');
  const reported = chromium.executablePath();
  if (reported && existsSync(reported)) return reported;

  log.warn('Playwright executablePath does not exist on disk, falling back', {
    namespace: NS,
    reported,
  });

  const roots = playwrightBrowserRoots(reported, process.env, process.platform, homedir());
  const found = await findInstalledChromium(roots, reported);
  if (found) {
    log.warn('Using an installed Chromium other than the one Playwright expects', {
      namespace: NS,
      reported,
      found,
    });
    return found;
  }

  throw new Error(chromiumMissingMessage(process.platform, reported, roots));
}

/** What the user sees when no Chromium is installed: what was looked for, where, and the fix. */
export function chromiumMissingMessage(
  platform: NodeJS.Platform,
  reported: string | undefined,
  roots: string[],
): string {
  // Linux also needs Chromium's shared libraries; Playwright installs them with --with-deps.
  const install =
    platform === 'linux'
      ? 'bunx playwright install --with-deps chromium'
      : 'bunx playwright install chromium';
  return [
    'browser-unavailable: Chromium is not installed on the runner.',
    `Fix: run \`${install}\` on the runner machine, then press Reconnect.`,
    'Or set PLAYWRIGHT_BROWSERS_PATH to a folder that contains a chromium-N folder.',
    reported ? `Expected: ${reported}` : null,
    `Searched: ${roots.join(', ')}`,
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

/** Where Playwright may keep its browsers, most specific first, without duplicates. */
export function playwrightBrowserRoots(
  reported: string | undefined,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home: string,
): string[] {
  const roots: string[] = [];
  // `<root>/chromium-N/<platform dir>/<binary...>`: the root is the parent of `chromium-N`.
  const fromReported = reported ? browsersRootOf(reported) : null;
  if (fromReported) roots.push(fromReported);
  if (env.PLAYWRIGHT_BROWSERS_PATH) roots.push(env.PLAYWRIGHT_BROWSERS_PATH);
  if (platform === 'win32') {
    roots.push(join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'ms-playwright'));
  } else if (platform === 'darwin') {
    roots.push(join(home, 'Library', 'Caches', 'ms-playwright'));
  } else {
    roots.push(join(env.XDG_CACHE_HOME || join(home, '.cache'), 'ms-playwright'));
  }
  return [...new Set(roots)];
}

function browsersRootOf(executable: string): string | null {
  const parts = executable.split(/[\\/]/);
  const idx = parts.findIndex((p) => /^chromium-\d+$/.test(p));
  if (idx <= 0) return null;
  return parts.slice(0, idx).join(executable.includes('\\') ? '\\' : '/');
}

/** Binary paths inside `chromium-N/`, the reported layout first. */
function chromiumSubpaths(reported: string | undefined): string[] {
  const known = [
    'chrome-win64/chrome.exe',
    'chrome-win/chrome.exe',
    'chrome-linux64/chrome',
    'chrome-linux/chrome',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
  ];
  if (!reported) return known;
  const parts = reported.split(/[\\/]/);
  const idx = parts.findIndex((p) => /^chromium-\d+$/.test(p));
  const tail = idx >= 0 ? parts.slice(idx + 1).join('/') : '';
  return tail ? [...new Set([tail, ...known])] : known;
}

/** Newest `chromium-N` binary that exists under any of `roots`, or null. */
export async function findInstalledChromium(
  roots: string[],
  reported?: string,
): Promise<string | null> {
  const subpaths = chromiumSubpaths(reported);
  for (const root of roots) {
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      continue;
    }
    const chromiumDirs = entries
      .filter((e) => /^chromium-\d+$/.test(e))
      .map((dir) => ({ dir, version: Number.parseInt(dir.slice('chromium-'.length), 10) }))
      .sort((a, b) => b.version - a.version);

    for (const { dir } of chromiumDirs) {
      for (const subpath of subpaths) {
        const candidate = join(root, dir, subpath);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return null;
}

const majorCache = new Map<string, number | null>();

/**
 * Major version of a Chromium binary. On Windows it is read from the install
 * folder and the binary is never run: `chrome.exe --version` prints nothing
 * there and opens a visible browser window instead.
 */
export async function chromeMajorFor(
  binary: string,
  platform: NodeJS.Platform = process.platform,
  runVersion: (binary: string) => Promise<string> = async (bin) =>
    (await execFileAsync(bin, ['--version'], { timeout: 10_000 })).stdout,
): Promise<number | null> {
  if (platform === 'win32') return chromeMajorFromInstallEntries(await readdir(dirname(binary)));
  return parseChromeMajor(await runVersion(binary));
}

/** Major version of a binary, read once. */
async function binaryMajorFor(binary: string): Promise<number | null> {
  if (majorCache.has(binary)) return majorCache.get(binary) ?? null;
  let major: number | null = null;
  try {
    major = await chromeMajorFor(binary);
  } catch (err) {
    log.warn('Could not read Chromium version; keeping default user agent', {
      namespace: NS,
      binary,
      error: String(err),
    });
  }
  majorCache.set(binary, major);
  return major;
}

/** Refuse a Chromium older than the one that last wrote the profile (it would crash). */
async function assertProfileNotNewer(
  binary: string,
  binaryMajor: number | null,
  profileDir: string,
) {
  if (binaryMajor === null) return;
  const profileMajor = await profileChromeMajor(profileDir);
  if (profileMajor === null || profileMajor <= binaryMajor) return;
  log.warn('Browser profile is newer than the runner Chromium', {
    namespace: NS,
    binary,
    binaryMajor,
    profileMajor,
  });
  throw new Error(profileDowngradeMessage({ profileMajor, binaryMajor, binary, profileDir }));
}

export class BrowserHost implements BrowserHostLike {
  // fallow-ignore-next-line unused-class-member
  readonly kind = 'headless' as const;
  // fallow-ignore-next-line unused-class-member
  readonly desktopInstanceId: string | undefined = undefined;

  private constructor(
    private readonly proc: ChildProcess,
    private readonly exited: Promise<void>,
    readonly browser: Browser,
    readonly port: number,
    readonly userAgent: string | null,
  ) {}

  /** Spawn Chromium on the profile and connect Playwright to it. */
  static launch(opts: BrowserHostOptions): ResultAsync<BrowserHost, Error> {
    return ResultAsync.fromPromise(BrowserHost.launchInner(opts), toError);
  }

  private static async launchInner(opts: BrowserHostOptions): Promise<BrowserHost> {
    await mkdir(opts.profileDir, { recursive: true, mode: 0o700 });
    await chmod(opts.profileDir, 0o700).catch(() => {});
    // A Chromium left behind by a runtime that died without its shutdown
    // hooks still holds the profile; launching would exit with code 21.
    await reclaimOrphanedProfile(opts.profileDir);
    const binaryMajor = await binaryMajorFor(opts.binary);
    await assertProfileNotNewer(opts.binary, binaryMajor, opts.profileDir);
    await forgetLastSession(opts.profileDir);
    const userAgent = binaryMajor ? regularChromeUserAgent(binaryMajor) : null;

    const args = [
      `--remote-debugging-port=${opts.port}`,
      '--remote-debugging-address=127.0.0.1',
      '--headless=new',
      '--no-sandbox',
      // Software WebGL through SwiftShader. Without a GPU, recent Chromium
      // only falls back to SwiftShader when explicitly allowed, so with
      // `--disable-gpu` alone pages that need WebGL (games, maps, 3D) fail.
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-size=${opts.windowWidth},${opts.windowHeight}`,
      `--user-data-dir=${opts.profileDir}`,
      ...(userAgent ? [`--user-agent=${userAgent}`] : []),
      'about:blank',
    ];
    log.info('Launching Chromium host', { namespace: NS, binary: opts.binary, port: opts.port });

    const proc = spawn(opts.binary, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: buildChildEnv(),
      detached: false,
    });

    // Chromium dumps useful boot failures on stderr (missing .so libs, a
    // profile locked by another process, sandbox errors).
    const stderrTail: string[] = [];
    proc.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderrTail.push(text);
      if (stderrTail.length > 20) stderrTail.shift();
      if (text.includes('FATAL') || text.includes('error while loading shared libraries')) {
        log.warn('Chromium stderr', { namespace: NS, text: text.slice(0, 400) });
      }
    });

    let exited = false;
    let exitDetail = '';
    const exitedPromise = new Promise<void>((resolve) => {
      proc.on('error', (e) => {
        exited = true;
        exitDetail = `spawn failed: ${e.message}`;
        resolve();
      });
      proc.on('exit', (code, signal) => {
        exited = true;
        exitDetail = `Chromium exited with code ${code}${signal ? ` (${signal})` : ''}: ${stderrTail.join('').slice(-400)}`;
        resolve();
      });
    });
    void exitedPromise.then(() => {
      log.info('Chromium host exited', { namespace: NS, port: opts.port, detail: exitDetail });
      opts.onExit(exitDetail);
    });

    const { waitForChrome } = await import('@funny/core/chrome');
    try {
      await Promise.race([
        waitForChrome('127.0.0.1', opts.port, SPAWN_TIMEOUT_MS),
        exitedPromise.then(() => {
          throw new Error(exitDetail);
        }),
      ]);
    } catch (e) {
      if (!exited) proc.kill('SIGKILL');
      throw new Error(
        exited
          ? exitDetail
          : `Chromium did not expose CDP on port ${opts.port} within ${SPAWN_TIMEOUT_MS}ms (${toError(e).message}). stderr tail: ${stderrTail.join('').slice(-400)}`,
        { cause: e },
      );
    }

    const { chromium } = await import('playwright');
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${opts.port}`);
      await closeLeftoverPages(browser);
      return new BrowserHost(proc, exitedPromise, browser, opts.port, userAgent);
    } catch (e) {
      proc.kill('SIGKILL');
      throw toError(e);
    }
  }

  /** Open a new tab in the persistent profile or in a fresh ephemeral context. */
  newTab(profile: BrowserProfileKind): ResultAsync<BrowserTab, Error> {
    return ResultAsync.fromPromise(
      (async () => {
        const ephemeralContext =
          profile === 'ephemeral'
            ? await this.browser.newContext({
                viewport: null,
                userAgent: this.userAgent || undefined,
              })
            : null;
        const context = ephemeralContext ?? this.browser.contexts()[0];
        if (!context) throw new Error('browser-unavailable: no default browser context');
        // An ephemeral context opens its own window; default-context pages
        // would share one, so each gets a window of its own.
        const page = ephemeralContext
          ? await context.newPage()
          : await this.newWindowPage(context).catch(() => context.newPage());
        return { page, targetId: await targetIdOf(context, page), ephemeralContext };
      })(),
      toError,
    );
  }

  /**
   * A default-context page in a new window. Each session sizes its window to
   * its viewport (the screencast captures the window's content area), which
   * must not resize the other sessions' pages.
   */
  private async newWindowPage(context: BrowserContext): Promise<Page> {
    const cdp = await this.browser.newBrowserCDPSession();
    try {
      let created!: (targetId: string) => void;
      const createdId = new Promise<string>((resolve) => (created = resolve));
      const opened = context.waitForEvent('page', {
        predicate: async (page) => (await targetIdOf(context, page)) === (await createdId),
        timeout: 10_000,
      });
      opened.catch(() => {});
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'about:blank',
        newWindow: true,
      });
      created(targetId);
      return await opened;
    } finally {
      await cdp.detach().catch(() => {});
    }
  }

  /** Close a tab (and its ephemeral context). Never throws. */
  async closeTab(tab: BrowserTab): Promise<void> {
    await tab.page.close().catch(() => {});
    if (tab.ephemeralContext) await tab.ephemeralContext.close().catch(() => {});
  }

  // fallow-ignore-next-line unused-class-member
  pageWebSocketUrl(_targetId: string): string | undefined {
    return undefined;
  }

  get alive(): boolean {
    return this.proc.exitCode === null && !this.proc.killed;
  }

  /**
   * Disconnect Playwright and stop Chromium; resolves once the process has
   * exited, so the profile directory is no longer being written, or after
   * EXIT_TIMEOUT_MS when the system is slow to end it.
   */
  async shutdown(): Promise<void> {
    if (!(await settledWithin(this.browser.close(), DISCONNECT_TIMEOUT_MS))) {
      log.warn('Playwright did not disconnect in time; stopping Chromium anyway', {
        namespace: NS,
        port: this.port,
      });
    }
    if (this.proc.exitCode === null && !this.proc.killed) {
      this.proc.kill('SIGTERM');
      const force = setTimeout(() => {
        if (this.proc.exitCode === null) this.proc.kill('SIGKILL');
      }, 2000);
      force.unref?.();
      if (!(await settledWithin(this.exited, EXIT_TIMEOUT_MS))) {
        log.warn('Chromium was stopped but has not exited yet', {
          namespace: NS,
          port: this.port,
          pid: this.proc.pid,
        });
      }
      clearTimeout(force);
    }
  }
}
