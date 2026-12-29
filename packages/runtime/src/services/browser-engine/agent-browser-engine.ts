/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain depends: AgentBrowserCli
 *
 * Browser sessions on agent-browser daemons (openspec `agent-browser-engine`,
 * D3, D7):
 *
 * - A persistent session is a daemon of its own attached over CDP to the
 *   user's Chrome, in a tab pinned to it (`AGENT_BROWSER_CDP=<url> --pin-tab tab new`).
 *   The Chrome belongs to the user's HOST daemon (`--profile`), started with
 *   the first persistent session and closed with the last one: Chrome locks a
 *   profile to one process, so this is how a user's sessions share logins.
 * - An ephemeral session is a daemon with its own Chrome and no profile.
 * - A read-only thread's session runs under an action policy that denies
 *   downloads and uploads.
 *
 * Every name, directory and flag comes from the user id and the session id
 * the runner already trusts; nothing comes from the agent. Sessions close on
 * request, with their thread, on runner shutdown, or as idle by the session
 * manager's rules (`closesAsIdle`); each daemon also has an idle
 * timeout above those rules, so a daemon the runner lost track of still ends.
 */

import { chmodSync, mkdirSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { join } from 'path';

import {
  attachBrowserDownloads,
  closeBrowserTarget,
  watchBrowserTargets,
  type BrowserDownloadEvent,
  type BrowserDownloads,
  type BrowserTargetEvent,
  type BrowserTargets,
} from '@funny/core/chrome';
import { errAsync, okAsync, ResultAsync, type Result } from 'neverthrow';
import type { z } from 'zod';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { metric } from '../../lib/telemetry.js';
import type { BrowserToolError } from '../browser-automation/browser-tools.js';
import { downloadsDirFor } from '../browser-session/downloads.js';
import { closesAsIdle, threadAgentRunning } from '../browser-session/idle-rules.js';
import { MAX_SESSIONS } from '../browser-session/session-record.js';
import {
  clearEmbeddedProfile,
  resolveEmbeddedBrowser,
  type EmbeddedBrowserLookup,
} from './agent-browser-embedded.js';
import { type AgentBrowserInstall, ensureAgentBrowser } from './agent-browser-install.js';
import {
  cdpUrlDataSchema,
  ignoredDataSchema,
  openDataSchema,
  tabListDataSchema,
  tabNewDataSchema,
} from './agent-browser-schemas.js';
import {
  daemonSessionName,
  runAgentBrowser,
  userBrowserDir,
  type AgentBrowserUser,
  type RunAgentBrowserOptions,
} from './agent-browser.js';
import type {
  BrowserEngine,
  BrowserEngineSession,
  EngineCloseReason,
  OpenEngineSessionOptions,
} from './engine.js';

const NS = 'agent-browser-engine';
/** The daemon of a user's Chrome and persistent profile (D3). */
const HOST_SESSION = 'host';
/** Same cap as the tools' snapshots (`browser-tools.ts`). */
const MAX_OUTPUT_CHARS = 40_000;
/** Above funny's own idle rules (30 min with a panel), so those decide first. */
const SESSION_DAEMON_IDLE = '45m';
/** Denied for read-only threads (D7). */
const READ_ONLY_POLICY = { default: 'allow', deny: ['download', 'upload'] };
/** Well inside `SESSION_DAEMON_IDLE`, so a session in use never loses its daemon. */
const TOUCH_INTERVAL_MS = 10 * 60_000;

/** One open session and what the engine needs to drive and close it. */
export interface AgentBrowserSession extends BrowserEngineSession {
  /** The daemon's session name (`s<hash>`). */
  daemon: string;
  /** The funny user and data directory its socket directory belongs to. */
  user: AgentBrowserUser;
  /** Flags passed with every command, so a restarted daemon comes back the same. */
  flags: string[];
  /** The browser's URL passed with every command, or null for a session with its own Chrome. */
  attachTo: string | null;
  readOnly: boolean;
  targetId: string | null;
  /** Tabs the session left for a popup it followed, most recent last (closed with it). */
  backgroundTargets: string[];
  /** The DevTools URL of the Chrome holding the tab: the panel's `ChromeSession` attaches through it (D4). */
  cdpUrl: string;
  /** A tab of the desktop app (through its relay) or of the engine's own Chrome (D12). */
  mode: 'embedded' | 'headless';
  /** The desktop app instance hosting an embedded tab, so its panel shows the tab natively. */
  desktopInstanceId: string | null;
  panelAttached: boolean;
  lastHeartbeat: number;
  lastAgentActivity: number;
  lastUserActivity: number;
  /** When the idle sweep last saw the thread's agent running (`idle-rules.ts`). */
  agentRunSeenAt: number;
}

interface UserHost {
  cdpUrl: string;
  /** The host's own blank tab, kept so Chrome never runs out of tabs. */
  targetId: string | null;
  options: RunAgentBrowserOptions;
}

/** The browser a persistent session attaches to: the user's headless host, or the desktop app's. */
type AttachBrowser =
  | { mode: 'headless'; host: UserHost }
  | { mode: 'embedded'; cdpUrl: string; instanceId: string };

interface OpenedTab {
  flags: string[];
  attachTo: string | null;
  cdpUrl: string;
  targetId: string | null;
  url: string;
  mode: 'embedded' | 'headless';
  desktopInstanceId: string | null;
}

type RunCommand = <S extends z.ZodType>(
  args: string[],
  schema: S,
  options: RunAgentBrowserOptions,
) => ResultAsync<z.output<S>, BrowserToolError>;

export interface AgentBrowserEngineDeps {
  run: RunCommand;
  install: (userId: string) => ResultAsync<AgentBrowserInstall, BrowserToolError>;
  dataDir: string;
  now: () => number;
  agentRunning: (threadId: string) => boolean;
  /** Writes an owner-only file (the read-only action policy). */
  writePrivateFile: (path: string, content: string) => void;
  /** A session ended without its caller asking (idle, its browser gone). */
  onClosed: (session: AgentBrowserSession, reason: EngineCloseReason) => void;
  /** Watch a browser's downloads (task 5.4); `attachBrowserDownloads` in production. */
  attachDownloads: (
    browserUrl: string,
    dir: string,
    onEvent: (event: BrowserDownloadEvent) => void,
  ) => ResultAsync<BrowserDownloads, Error>;
  /** A download of one of the user's browsers began or moved on. */
  onDownloadEvent: (userId: string, event: BrowserDownloadEvent) => void;
  /** Watch a browser's tabs (task 5.6); `watchBrowserTargets` in production. */
  attachTargets: (
    browserUrl: string,
    onEvent: (event: BrowserTargetEvent) => void,
  ) => ResultAsync<BrowserTargets, Error>;
  /** A tab of one of the user's browsers opened (with its opener) or closed. */
  onTargetEvent: (userId: string, event: BrowserTargetEvent) => void;
  /** The desktop app's browser for a user, or why there is none (D12). */
  resolveEmbedded: (userId: string) => Promise<EmbeddedBrowserLookup>;
  /** Clear the user's profile in the desktop app. */
  clearEmbeddedProfile: (profileEndpoint: string) => Promise<void>;
  /** Close a tab through its browser's DevTools URL (agent-browser refuses a browser's last tab). */
  closeTarget: (browserUrl: string, targetId: string) => ResultAsync<void, Error>;
}

function writePrivateFile(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
}

const defaultDeps = (): AgentBrowserEngineDeps => ({
  run: runAgentBrowser,
  install: ensureAgentBrowser,
  dataDir: DATA_DIR,
  now: Date.now,
  agentRunning: threadAgentRunning,
  writePrivateFile,
  onClosed: () => {},
  attachDownloads: attachBrowserDownloads,
  onDownloadEvent: () => {},
  attachTargets: watchBrowserTargets,
  onTargetEvent: () => {},
  resolveEmbedded: resolveEmbeddedBrowser,
  clearEmbeddedProfile,
  closeTarget: closeBrowserTarget,
});

/**
 * The page-level DevTools URL of a session's tab, from its browser's URL
 * (`ws://127.0.0.1:<port>/devtools/browser/<id>`): what `ChromeSession`'s
 * `targetUrl` takes. Null when the browser URL is not a local DevTools URL.
 */
export function pageDevtoolsUrl(cdpUrl: string, targetId: string): string | null {
  // The desktop relay serves each user's profile under a path prefix (and names no browser id): keep it.
  const match =
    /^(ws:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/[^?#]*)?)\/devtools\/browser(?:\/[^/?#]+)?$/.exec(
      cdpUrl,
    );
  if (!match) return null;
  return `${match[1]}/devtools/page/${targetId}`;
}

const optionsOf = (
  session: Pick<AgentBrowserSession, 'user' | 'daemon' | 'flags' | 'attachTo'>,
): RunAgentBrowserOptions => ({
  user: session.user,
  session: session.daemon,
  flags: session.flags,
  attachTo: session.attachTo,
});

/** How to run a command on a browser session's own daemon (the tools' page driver). */
export function agentBrowserOptions(s: {
  backend: { session: AgentBrowserSession };
}): RunAgentBrowserOptions {
  return optionsOf(s.backend.session);
}

/** Where a session's `browser_diff` baselines are kept (removed with the session). */
export function baselineDir(session: Pick<AgentBrowserSession, 'user' | 'daemon'>): string {
  return join(
    userBrowserDir(session.user.userId, session.user.dataDir),
    'baselines',
    session.daemon,
  );
}

/** The directories and files of one user's browser on this runner. */
export function agentBrowserPaths(userId: string, dataDir: string) {
  const base = userBrowserDir(userId, dataDir);
  return {
    profile: join(base, 'profile'),
    downloads: downloadsDirFor(userId, dataDir),
    readOnlyPolicy: join(base, 'read-only-policy.json'),
  };
}

export class AgentBrowserEngine implements BrowserEngine {
  private readonly deps: AgentBrowserEngineDeps;
  private readonly sessions = new Map<string, AgentBrowserSession>();
  private readonly opening = new Map<string, Promise<unknown>>();
  /** One host start per user at a time; cleared when the host closes or dies. */
  private readonly hosts = new Map<string, ResultAsync<UserHost, BrowserToolError>>();
  /** Download watchers: `<userId>|host` for the user's Chrome, `<userId>|<sessionId>` for an ephemeral one's. */
  private readonly downloadWatchers = new Map<string, BrowserDownloads>();
  /** Tab watchers, keyed like the download watchers. */
  private readonly targetWatchers = new Map<string, BrowserTargets>();
  /** When each session's daemon last got a command from `touch`. */
  private readonly touchedAt = new Map<string, number>();
  /** Why each user's last persistent session went headless (null: the desktop app's). */
  private readonly headlessReasons = new Map<string, string | null>();
  /** Persistent opens of a user, one at a time (see `openAttached`). */
  private readonly attachQueue = new Map<string, Promise<unknown>>();

  constructor(deps: Partial<AgentBrowserEngineDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  get(userId: string, sessionId: string): AgentBrowserSession | null {
    const session = this.sessions.get(sessionId);
    return session && session.userId === userId ? session : null;
  }

  private user(userId: string) {
    return { userId, dataDir: this.deps.dataDir };
  }

  open(
    userId: string,
    sessionId: string,
    options: OpenEngineSessionOptions,
  ): ResultAsync<AgentBrowserSession, BrowserToolError> {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      // A session id never reaches another user's daemon.
      if (existing.userId !== userId) {
        return errAsync({ code: 'no-browser-session', message: 'No such browser session.' });
      }
      return okAsync(existing);
    }
    const inFlight = this.opening.get(sessionId);
    if (inFlight) {
      return ResultAsync.fromSafePromise(inFlight).andThen(() =>
        this.open(userId, sessionId, options),
      );
    }
    if (this.sessions.size >= MAX_SESSIONS) {
      return errAsync({
        code: 'too-many-sessions',
        message: `too-many-sessions: at most ${MAX_SESSIONS} browser sessions run on this runner.`,
      });
    }
    const creating = this.create(userId, sessionId, options);
    const settled = Promise.resolve(creating).then(() => undefined);
    this.opening.set(sessionId, settled);
    void settled.then(() => {
      if (this.opening.get(sessionId) === settled) this.opening.delete(sessionId);
    });
    return creating;
  }

  private create(
    userId: string,
    sessionId: string,
    options: OpenEngineSessionOptions,
  ): ResultAsync<AgentBrowserSession, BrowserToolError> {
    const readOnly = options.readOnly === true;
    const persistent = options.ephemeral !== true;
    const daemon = daemonSessionName(sessionId);
    return this.deps
      .install(userId)
      .andThen((install) =>
        this.sessionFlags(userId, readOnly).map((flags) => ({ install, flags })),
      )
      .andThen(({ install, flags }) =>
        persistent
          ? this.openAttached(userId, install, daemon, flags, options.url)
          : this.openOwn(userId, install, daemon, flags, options.url).andThen((opened) =>
              this.watchBrowser(userId, `${userId}|${sessionId}`, opened.cdpUrl).map(() => opened),
            ),
      )
      .andThen((opened) =>
        // agent-browser records requests from its first `network requests` on (0.45.1).
        this.deps
          .run(['network', 'requests'], ignoredDataSchema, {
            user: this.user(userId),
            session: daemon,
            flags: opened.flags,
            attachTo: opened.attachTo,
          })
          .map(() => opened)
          .orElse(() => okAsync(opened)),
      )
      .map(({ flags, attachTo, targetId, url, cdpUrl, mode, desktopInstanceId }) => {
        const now = this.deps.now();
        const session: AgentBrowserSession = {
          sessionId,
          userId,
          threadId: options.threadId,
          url,
          persistent,
          daemon,
          user: this.user(userId),
          flags,
          attachTo,
          readOnly,
          targetId,
          backgroundTargets: [],
          cdpUrl,
          mode,
          desktopInstanceId,
          panelAttached: options.origin === 'panel',
          lastHeartbeat: now,
          lastAgentActivity: options.origin === 'agent' ? now : 0,
          lastUserActivity: options.origin === 'panel' ? now : 0,
          agentRunSeenAt: 0,
        };
        this.sessions.set(sessionId, session);
        metric('browser_session.opened', 1, {
          unit: '1',
          type: 'sum',
          attributes: { engine: 'agent-browser', persistent: String(persistent), mode },
        });
        log.info('Opened browser session', {
          namespace: NS,
          sessionId,
          userId,
          persistent,
          readOnly,
          mode,
        });
        return session;
      })
      .mapErr((error) => {
        log.warn('Could not open browser session', {
          namespace: NS,
          sessionId,
          userId,
          code: error.code,
          error: error.message,
        });
        return error;
      });
  }

  /** Flags every session daemon gets; read-only adds the action policy (D7). */
  private sessionFlags(userId: string, readOnly: boolean): ResultAsync<string[], BrowserToolError> {
    const flags = [
      '--content-boundaries',
      '--max-output',
      String(MAX_OUTPUT_CHARS),
      '--no-auto-dialog',
      '--idle-timeout',
      SESSION_DAEMON_IDLE,
    ];
    if (!readOnly) return okAsync(flags);
    const policyPath = agentBrowserPaths(userId, this.deps.dataDir).readOnlyPolicy;
    try {
      this.deps.writePrivateFile(policyPath, JSON.stringify(READ_ONLY_POLICY));
    } catch (cause) {
      return errAsync({
        code: 'browser-unavailable',
        message: `Could not write the read-only browser policy: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    }
    return okAsync([...flags, '--action-policy', policyPath]);
  }

  /** An ephemeral session: its own Chrome, no profile. */
  private openOwn(
    userId: string,
    install: AgentBrowserInstall,
    daemon: string,
    sessionFlags: string[],
    url: string,
  ) {
    const flags = [
      ...sessionFlags,
      '--executable-path',
      install.chrome,
      '--download-path',
      agentBrowserPaths(userId, this.deps.dataDir).downloads,
    ];
    return this.deps
      .run(['open', url || 'about:blank'], openDataSchema, {
        user: this.user(userId),
        session: daemon,
        flags,
      })
      .andThen((opened) =>
        this.deps
          .run(['get', 'cdp-url'], cdpUrlDataSchema, {
            user: this.user(userId),
            session: daemon,
            flags,
          })
          .map(({ cdpUrl }): OpenedTab => ({
            flags,
            attachTo: null,
            cdpUrl,
            targetId: opened.targetId ?? null,
            url: opened.url,
            mode: 'headless',
            desktopInstanceId: null,
          })),
      );
  }

  /**
   * A persistent session: a tab of the user's Chrome, pinned to its own
   * daemon. One at a time per user, so the stray-tab cleanup after one attach
   * never closes the tab another attach is opening.
   */
  private openAttached(
    userId: string,
    install: AgentBrowserInstall,
    daemon: string,
    sessionFlags: string[],
    url: string,
  ): ResultAsync<OpenedTab, BrowserToolError> {
    const previous = this.attachQueue.get(userId) ?? Promise.resolve();
    const next = previous.then(() => this.attach(userId, install, daemon, sessionFlags, url));
    const settled = next.then(() => undefined);
    this.attachQueue.set(userId, settled);
    void settled.then(() => {
      if (this.attachQueue.get(userId) === settled) this.attachQueue.delete(userId);
    });
    return new ResultAsync(next);
  }

  private attach(
    userId: string,
    install: AgentBrowserInstall,
    daemon: string,
    sessionFlags: string[],
    url: string,
    retried = false,
  ): ResultAsync<OpenedTab, BrowserToolError> {
    return this.browserFor(userId, install).andThen((browser) => {
      const cdpUrl = browser.mode === 'embedded' ? browser.cdpUrl : browser.host.cdpUrl;
      const flags = [...sessionFlags, '--pin-tab'];
      const options = { user: this.user(userId), session: daemon, flags, attachTo: cdpUrl };
      return this.deps
        .run(['tab', 'new', url || 'about:blank'], tabNewDataSchema, options)
        .andThen((tab) => {
          // The headless host lists and closes; in the app, the session's own daemon does.
          const lister = browser.mode === 'headless' ? browser.host.options : options;
          const hostTab = browser.mode === 'headless' ? browser.host.targetId : null;
          return this.closeStrayTabs(userId, lister, hostTab, tab.targetId).map((): OpenedTab => ({
            flags,
            attachTo: cdpUrl,
            cdpUrl,
            targetId: tab.targetId,
            url: tab.url,
            mode: browser.mode,
            desktopInstanceId: browser.mode === 'embedded' ? browser.instanceId : null,
          }));
        })
        .orElse((error) => {
          // The browser went away (the user's Chrome crashed, the desktop app quit): choose again once.
          if (retried || error.code !== 'no-browser-session') return errAsync(error);
          if (browser.mode === 'headless') this.hosts.delete(userId);
          return this.attach(userId, install, daemon, sessionFlags, url, true);
        });
    });
  }

  /**
   * The desktop app's browser when the app offers it (D12), else the user's
   * headless host. Why the app was not used is kept for `browser_open`'s note.
   */
  private browserFor(
    userId: string,
    install: AgentBrowserInstall,
  ): ResultAsync<AttachBrowser, BrowserToolError> {
    return ResultAsync.fromSafePromise(this.deps.resolveEmbedded(userId)).andThen((lookup) => {
      if ('browserUrl' in lookup) {
        this.headlessReasons.set(userId, null);
        return this.watchBrowser(userId, `${userId}|embedded`, lookup.browserUrl).map(
          (): AttachBrowser => ({
            mode: 'embedded',
            cdpUrl: lookup.browserUrl,
            instanceId: lookup.instanceId,
          }),
        );
      }
      this.headlessReasons.set(userId, lookup.reason);
      return this.hostFor(userId, install).map((host): AttachBrowser => ({
        mode: 'headless',
        host,
      }));
    });
  }

  /** Why the user's last persistent session is headless; null when it is the desktop app's. */
  headlessReasonFor(userId: string): string | null {
    return this.headlessReasons.get(userId) ?? null;
  }

  /**
   * Attaching a daemon over CDP leaves an empty `about:blank` tab behind
   * (spike, 0.45.1). Close the blank tabs that are neither the host's own nor
   * a session's. Best effort: a tab left open is only memory.
   */
  private closeStrayTabs(
    userId: string,
    lister: RunAgentBrowserOptions,
    hostTab: string | null,
    newTarget: string,
  ): ResultAsync<void, never> {
    const keep = new Set<string>([newTarget]);
    if (hostTab) keep.add(hostTab);
    for (const s of this.sessions.values()) {
      if (s.userId !== userId) continue;
      if (s.targetId) keep.add(s.targetId);
      // A popup may still be blank while it loads.
      for (const t of s.backgroundTargets) keep.add(t);
    }
    return this.deps
      .run(['tab', 'list'], tabListDataSchema, lister)
      .andThen(({ tabs }) => {
        const stray = tabs.filter((t) => t.url === 'about:blank' && !keep.has(t.targetId));
        return ResultAsync.combine(
          stray.map((t) => this.deps.run(['tab', 'close', t.targetId], ignoredDataSchema, lister)),
        );
      })
      .map(() => undefined)
      .orElse((error) => {
        log.debug('Could not close stray browser tabs', {
          namespace: NS,
          userId,
          error: error.message,
        });
        return okAsync(undefined);
      });
  }

  private hostFor(
    userId: string,
    install: AgentBrowserInstall,
  ): ResultAsync<UserHost, BrowserToolError> {
    const known = this.hosts.get(userId);
    if (known) return known;
    const paths = agentBrowserPaths(userId, this.deps.dataDir);
    const options: RunAgentBrowserOptions = {
      user: this.user(userId),
      session: HOST_SESSION,
      // No idle timeout: the host's own commands stop after it starts, while its tabs are in use.
      flags: [
        '--executable-path',
        install.chrome,
        '--profile',
        paths.profile,
        '--download-path',
        paths.downloads,
        '--no-auto-dialog',
      ],
    };
    const starting = this.deps
      .run(['open', 'about:blank'], openDataSchema, options)
      .andThen((opened) =>
        this.deps
          .run(['get', 'cdp-url'], cdpUrlDataSchema, options)
          .map(({ cdpUrl }): UserHost => ({ cdpUrl, targetId: opened.targetId ?? null, options }))
          .andThen((host) =>
            this.watchBrowser(userId, `${userId}|host`, host.cdpUrl).map(() => host),
          ),
      )
      .mapErr((error) => {
        // A host that started but cannot be attached to must not keep the profile locked.
        this.hosts.delete(userId);
        void this.deps.run(['close'], ignoredDataSchema, {
          user: this.user(userId),
          session: HOST_SESSION,
        });
        return error;
      });
    this.hosts.set(userId, starting);
    return starting;
  }

  async close(userId: string, sessionId: string, reason: EngineCloseReason): Promise<void> {
    const session = this.get(userId, sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.touchedAt.delete(sessionId);
    const options = optionsOf(session);
    if (session.mode === 'embedded') {
      // agent-browser refuses a browser's last tab, which an app profile's tab may be: close through CDP.
      for (const target of [...session.backgroundTargets, session.targetId]) {
        if (target) await this.deps.closeTarget(session.cdpUrl, target);
      }
    } else {
      for (const target of session.backgroundTargets) {
        await this.deps.run(['tab', 'close', target], ignoredDataSchema, options);
      }
      if (session.persistent) {
        // Close the session's own tab first: the daemon's close detaches from the user's Chrome.
        await this.deps.run(['tab', 'close'], ignoredDataSchema, options);
      }
    }
    await this.deps.run(['close'], ignoredDataSchema, options);
    await this.unwatchBrowser(`${userId}|${sessionId}`);
    await rm(baselineDir(session), { recursive: true, force: true });
    log.info('Closed browser session', { namespace: NS, sessionId, userId, reason });
    metric('browser_session.closed', 1, {
      unit: '1',
      type: 'sum',
      attributes: { engine: 'agent-browser', reason },
    });
    if (session.mode === 'embedded') await this.unwatchEmbeddedIfUnused(userId);
    else if (session.persistent) await this.closeHostIfUnused(userId);
  }

  private async unwatchEmbeddedIfUnused(userId: string): Promise<void> {
    if ([...this.sessions.values()].some((s) => s.userId === userId && s.mode === 'embedded')) {
      return;
    }
    await this.unwatchBrowser(`${userId}|embedded`);
  }

  private async closeHostIfUnused(userId: string): Promise<void> {
    const usesHost = (s: AgentBrowserSession) =>
      s.userId === userId && s.persistent && s.mode === 'headless';
    if ([...this.sessions.values()].some(usesHost)) return;
    if (!this.hosts.has(userId)) return;
    this.hosts.delete(userId);
    await this.unwatchBrowser(`${userId}|host`);
    await this.deps.run(['close'], ignoredDataSchema, {
      user: this.user(userId),
      session: HOST_SESSION,
    });
  }

  /**
   * Watch a browser: its downloads (saved under their guid in the user's
   * folder, reported to `onDownloadEvent`) and its tabs (`onTargetEvent`, for
   * popups). Best effort: a browser that cannot be watched still opens; its
   * downloads go unreported and its popups are not followed.
   */
  private watchBrowser(userId: string, key: string, browserUrl: string): ResultAsync<void, never> {
    const warn = (what: string) => (error: Error) => {
      log.warn(`Could not watch browser ${what}`, { namespace: NS, userId, error: error.message });
      return okAsync<void, never>(undefined);
    };
    const dir = agentBrowserPaths(userId, this.deps.dataDir).downloads;
    const downloads = this.downloadWatchers.has(key)
      ? okAsync<void, never>(undefined)
      : this.deps
          .attachDownloads(browserUrl, dir, (event) => this.deps.onDownloadEvent(userId, event))
          .map((watcher) => {
            this.downloadWatchers.set(key, watcher);
          })
          .orElse(warn('downloads'));
    const targets = this.targetWatchers.has(key)
      ? okAsync<void, never>(undefined)
      : this.deps
          .attachTargets(browserUrl, (event) => this.deps.onTargetEvent(userId, event))
          .map((watcher) => {
            this.targetWatchers.set(key, watcher);
          })
          .orElse(warn('tabs'));
    return ResultAsync.combine([downloads, targets]).map(() => undefined);
  }

  private async unwatchBrowser(key: string): Promise<void> {
    const downloads = this.downloadWatchers.get(key);
    this.downloadWatchers.delete(key);
    const targets = this.targetWatchers.get(key);
    this.targetWatchers.delete(key);
    await Promise.all([downloads?.detach(), targets?.detach()]);
  }

  /**
   * Make `targetId` the tab the session's daemon acts on (a popup it follows,
   * or the tab it returns to). The caller keeps `backgroundTargets`.
   */
  switchTab(
    userId: string,
    sessionId: string,
    targetId: string,
  ): ResultAsync<void, BrowserToolError> {
    const session = this.get(userId, sessionId);
    if (!session) {
      return errAsync({ code: 'no-browser-session', message: 'No such browser session.' });
    }
    return this.deps.run(['tab', targetId], ignoredDataSchema, optionsOf(session)).map(() => {
      session.targetId = targetId;
    });
  }

  /** Cancel a download of one of the user's browsers (the guid is unique to one of them). */
  cancelDownload(userId: string, guid: string): void {
    const cancels: Array<PromiseLike<Result<void, Error>>> = [];
    for (const [key, watcher] of this.downloadWatchers) {
      if (key.startsWith(`${userId}|`)) cancels.push(watcher.cancel(guid));
    }
    void Promise.all(cancels).then((results) => {
      if (results.some((result) => result.isOk())) return;
      log.warn('A browser download could not be canceled; its file is dropped when it ends', {
        namespace: 'browser-session',
        errors: results.flatMap((result) => (result.isErr() ? [result.error.message] : [])),
      });
    });
  }

  /**
   * Keep a session's daemon alive while its panel is in use: the daemon's
   * idle timeout counts only agent-browser commands, and panel input goes to
   * Chrome directly. At most one cheap command per `TOUCH_INTERVAL_MS`.
   */
  touch(userId: string, sessionId: string): void {
    const session = this.get(userId, sessionId);
    if (!session) return;
    const now = this.deps.now();
    if (now - (this.touchedAt.get(sessionId) ?? 0) < TOUCH_INTERVAL_MS) return;
    this.touchedAt.set(sessionId, now);
    void this.deps.run(['get', 'url'], ignoredDataSchema, optionsOf(session));
  }

  /** Stop the user's Chrome and remove its persistent profile (no session of the user may be open). */
  async clearProfile(userId: string): Promise<void> {
    // The desktop app's profile too, when the app is there (the embedded mode's logins).
    const embedded = await this.deps.resolveEmbedded(userId);
    if ('profileEndpoint' in embedded)
      await this.deps.clearEmbeddedProfile(embedded.profileEndpoint);
    await this.closeHostIfUnused(userId);
    await rm(agentBrowserPaths(userId, this.deps.dataDir).profile, {
      recursive: true,
      force: true,
    });
  }

  async closeForThread(userId: string, threadId: string): Promise<void> {
    const ids: string[] = [];
    for (const s of this.sessions.values()) {
      if (s.userId === userId && s.threadId === threadId) ids.push(s.sessionId);
    }
    for (const id of ids) await this.close(userId, id, 'thread-closed');
  }

  async closeAll(): Promise<void> {
    const open = [...this.sessions.values()];
    await Promise.all(open.map((s) => this.close(s.userId, s.sessionId, 'shutdown')));
    const users = [...this.hosts.keys()];
    await Promise.all(users.map((userId) => this.closeHostIfUnused(userId)));
  }

  /** Close the thread-bound sessions that are idle by `closesAsIdle`. */
  async reap(): Promise<void> {
    const now = this.deps.now();
    const idle = [...this.sessions.values()].filter(
      (s) => s.threadId !== null && closesAsIdle(s, now, this.deps.agentRunning),
    );
    for (const session of idle) {
      await this.close(session.userId, session.sessionId, 'idle');
      this.deps.onClosed(session, 'idle');
    }
  }
}
