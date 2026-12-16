/**
 * @domain subdomain: Browser Automation
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: infrastructure
 * @domain depends: ActivityTracker
 *
 * Makes agent-browser usable on this runner (openspec `agent-browser-engine`,
 * D8): checks the binary is the version funny is tested with, and downloads
 * its Chrome for Testing on first use under `~/.funny/provider-tools/agent-browser`
 * (agent-browser installs into `$HOME/.agent-browser/browsers`, so the
 * download runs with `HOME` pointed there). The download is reported as a
 * `browser.install` activity, unless a system Chrome or Chromium is installed,
 * which is used instead; when it fails, `agent-browser doctor` output is
 * attached to the error.
 */

import { existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';

import { execute, type ProcessResult } from '@funny/core/git';
import { errAsync, okAsync, type Result, ResultAsync } from 'neverthrow';

import { DATA_DIR } from '../../lib/data-dir.js';
import { log } from '../../lib/logger.js';
import { beginActivity } from '../activity-tracker.js';
import type { BrowserToolError } from '../browser-automation/browser-tools.js';
import { AGENT_BROWSER_VERSION, resolveAgentBrowserBinary } from './agent-browser.js';

const INSTALL_TIMEOUT_MS = 10 * 60_000;
const DOCTOR_TIMEOUT_MS = 60_000;

/** The directory used as `HOME` for agent-browser's own downloads. */
function agentBrowserToolsDir(dataDir: string = DATA_DIR): string {
  return join(dataDir, 'provider-tools', 'agent-browser');
}

/** `agent-browser 0.45.1` → null when it is the pinned version, else why not. */
export function versionMismatch(versionOutput: string): string | null {
  const found = /agent-browser\s+v?(\d+\.\d+\.\d+\S*)/.exec(versionOutput)?.[1];
  if (!found)
    return `could not read the agent-browser version from "${versionOutput.trim().slice(0, 100)}"`;
  if (found !== AGENT_BROWSER_VERSION) {
    return `agent-browser ${found} is installed, but funny is tested with ${AGENT_BROWSER_VERSION}`;
  }
  return null;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The Chrome executable inside one `chrome-<version>` directory. */
function chromeExecutableIn(dir: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return join(dir, 'chrome.exe');
  if (platform === 'darwin') {
    return join(
      dir,
      'Google Chrome for Testing.app',
      'Contents',
      'MacOS',
      'Google Chrome for Testing',
    );
  }
  return join(dir, 'chrome');
}

export interface InstallFs {
  exists(path: string): boolean;
  list(dir: string): string[];
  /** Creates an owner-only directory (agent-browser hangs when its `HOME` does not exist). */
  ensureDir(dir: string): void;
}

const realFs: InstallFs = {
  ensureDir: (dir) => mkdirSync(dir, { recursive: true, mode: 0o700 }),
  exists: existsSync,
  list: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
};

/** The newest Chrome agent-browser installed under `toolsDir`, or null. */
export function findInstalledChrome(
  toolsDir: string,
  fs: InstallFs = realFs,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const browsers = join(toolsDir, '.agent-browser', 'browsers');
  const versions = fs
    .list(browsers)
    .map((name) => /^chrome-(\d+(?:\.\d+)*)$/.exec(name)?.[1])
    .filter((v): v is string => Boolean(v))
    .sort(compareVersions)
    .reverse();
  for (const version of versions) {
    const executable = chromeExecutableIn(join(browsers, `chrome-${version}`), platform);
    if (fs.exists(executable)) return executable;
  }
  return null;
}

/** Where an installed Google Chrome or Chromium usually lives, most preferred first. */
function systemChromeCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  if (platform === 'win32') {
    return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap((dir) =>
      dir ? [join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')] : [],
    );
  }
  return [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

/** The first system Chrome that exists, or null. */
export function findSystemChrome(
  fs: InstallFs = realFs,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return systemChromeCandidates(platform).find((path) => fs.exists(path)) ?? null;
}

export interface InstallDeps {
  binary: () => string | null;
  /** `FUNNY_AGENT_BROWSER_CHROME`: a Chrome to use instead of downloading one. */
  configuredChrome: () => string | undefined;
  /** A Chrome installed on the machine, used before downloading one. */
  systemChrome: () => string | null;
  run: (
    binary: string,
    args: string[],
    env: Record<string, string>,
    timeoutMs: number,
  ) => Promise<ProcessResult>;
  fs: InstallFs;
  begin: typeof beginActivity;
  toolsDir: string;
}

const realDeps = (): InstallDeps => ({
  binary: resolveAgentBrowserBinary,
  configuredChrome: () => process.env.FUNNY_AGENT_BROWSER_CHROME || undefined,
  systemChrome: () => findSystemChrome(),
  run: (binary, args, env, timeout) =>
    execute(binary, args, { env, timeout, reject: false, skipPool: true }),
  fs: realFs,
  begin: beginActivity,
  toolsDir: agentBrowserToolsDir(),
});

function toolsEnv(toolsDir: string) {
  return { HOME: toolsDir, USERPROFILE: toolsDir };
}

function unavailable(message: string): BrowserToolError {
  return { code: 'browser-unavailable', message };
}

/**
 * The checks and the install, without the shared in-flight promise. Returns
 * the binary and the Chrome executable to start daemons with
 * (`--executable-path`).
 */
export function installAgentBrowser(
  userId: string,
  deps: InstallDeps = realDeps(),
): ResultAsync<AgentBrowserInstall, BrowserToolError> {
  const binary = deps.binary();
  if (!binary) {
    return errAsync(
      unavailable(
        `agent-browser is not installed on this runner. Install agent-browser@${AGENT_BROWSER_VERSION} or set FUNNY_AGENT_BROWSER_BIN.`,
      ),
    );
  }
  const env = toolsEnv(deps.toolsDir);
  const run = (args: string[], timeoutMs: number) =>
    ResultAsync.fromPromise(deps.run(binary, args, env, timeoutMs), (cause) =>
      unavailable(
        `agent-browser ${args[0]} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    );

  return run(['--version'], 10_000)
    .andThen((result) => {
      const mismatch = versionMismatch(result.stdout || result.stderr);
      return mismatch ? errAsync(unavailable(mismatch)) : okAsync(undefined);
    })
    .andThen(() => {
      // A Chrome the operator installed (or a test points at) needs no download.
      const configured = deps.configuredChrome();
      if (configured) {
        return deps.fs.exists(configured)
          ? okAsync({ binary, chrome: configured })
          : errAsync(unavailable(`FUNNY_AGENT_BROWSER_CHROME does not exist: ${configured}`));
      }
      const installed = findInstalledChrome(deps.toolsDir, deps.fs);
      if (installed) return okAsync({ binary, chrome: installed });
      // The download is 199 MB and can time out; a Chrome already on the
      // machine does the same job.
      const system = deps.systemChrome();
      if (system) {
        log.info('agent-browser uses the system Chrome', {
          namespace: 'agent-browser',
          chrome: system,
        });
        return okAsync({ binary, chrome: system });
      }

      const activity = deps.begin({
        kind: 'browser.install',
        userId,
        title: `Download Chrome for the browser (agent-browser ${AGENT_BROWSER_VERSION})`,
        input: { version: AGENT_BROWSER_VERSION },
        origin: 'implicit',
      });
      activity.step('Downloading Chrome for Testing');
      try {
        deps.fs.ensureDir(deps.toolsDir);
      } catch (cause) {
        const error = unavailable(
          `Could not create ${deps.toolsDir}: ${cause instanceof Error ? cause.message : String(cause)}`,
        );
        activity.fail(error.message);
        return errAsync<AgentBrowserInstall, BrowserToolError>(error);
      }
      return run(['install'], INSTALL_TIMEOUT_MS)
        .andThen((result) => {
          const chrome = findInstalledChrome(deps.toolsDir, deps.fs);
          if (result.exitCode === 0 && chrome) return okAsync({ binary, chrome });
          const output = (result.stderr || result.stdout).trim().slice(-800);
          return run(['doctor', '--offline', '--quick'], DOCTOR_TIMEOUT_MS)
            .orElse(() =>
              okAsync<ProcessResult, BrowserToolError>({ stdout: '', stderr: '', exitCode: 1 }),
            )
            .andThen((doctor) =>
              errAsync<AgentBrowserInstall, BrowserToolError>(
                unavailable(
                  [
                    `Could not install agent-browser's Chrome (exit ${result.exitCode}): ${output}`,
                    doctor.stdout.trim()
                      ? `agent-browser doctor:\n${doctor.stdout.trim().slice(-1500)}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join('\n'),
                ),
              ),
            );
        })
        .map((install) => {
          activity.succeed();
          return install;
        })
        .mapErr((error) => {
          activity.fail(error.message);
          log.warn('agent-browser install failed', {
            namespace: 'agent-browser',
            error: error.message,
          });
          return error;
        });
    });
}

export interface AgentBrowserInstall {
  binary: string;
  chrome: string;
}

let inFlight: Promise<Result<AgentBrowserInstall, BrowserToolError>> | null = null;
let ready: AgentBrowserInstall | null = null;

async function installOnce(userId: string): Promise<Result<AgentBrowserInstall, BrowserToolError>> {
  const result = await installAgentBrowser(userId);
  inFlight = null;
  if (result.isOk()) ready = result.value;
  return result;
}

/** agent-browser ready to start daemons; concurrent callers share one install per runner process. */
export function ensureAgentBrowser(
  userId: string,
): ResultAsync<AgentBrowserInstall, BrowserToolError> {
  if (ready) return okAsync(ready);
  const pending = inFlight ?? installOnce(userId);
  inFlight = pending;
  return new ResultAsync(pending);
}
