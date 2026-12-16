/**
 * agent-browser's install on first use (openspec `agent-browser-engine`, 2.2):
 * the version check, the "already installed" path, a download reported as an
 * activity, and a failed download with `doctor` output.
 */
import { describe, expect, test } from 'bun:test';

import type { ProcessResult } from '@funny/core/git';

import type { ActivityHandle } from '../../services/activity-tracker.js';
import {
  findInstalledChrome,
  findSystemChrome,
  installAgentBrowser,
  versionMismatch,
  type InstallDeps,
  type InstallFs,
} from '../../services/browser-engine/agent-browser-install.js';

const TOOLS = '/tools';
const BROWSERS = `${TOOLS}/.agent-browser/browsers`;

function fakeFs(files: string[]): InstallFs & { files: Set<string>; dirs: string[] } {
  const set = new Set(files);
  const dirs: string[] = [];
  return {
    files: set,
    dirs,
    ensureDir: (dir) => dirs.push(dir),
    exists: (path) => set.has(path),
    list: (dir) => {
      const prefix = `${dir}/`;
      const names = new Set<string>();
      for (const file of set) {
        if (file.startsWith(prefix)) names.add(file.slice(prefix.length).split('/')[0]!);
      }
      return [...names];
    },
  };
}

interface Recorder {
  calls: string[][];
  activity: { steps: string[]; outcome: string | null; kind: string | null };
}

function deps(
  fs: InstallFs & { files: Set<string>; dirs: string[] },
  answers: Record<string, ProcessResult | ((fs: Set<string>) => ProcessResult)>,
): InstallDeps & Recorder {
  const calls: string[][] = [];
  const activity = {
    steps: [] as string[],
    outcome: null as string | null,
    kind: null as string | null,
  };
  return {
    calls,
    activity,
    binary: () => '/bin/agent-browser',
    configuredChrome: () => undefined,
    systemChrome: () => null,
    toolsDir: TOOLS,
    fs,
    run: async (_binary, args, env) => {
      calls.push([...args, `HOME=${env.HOME}`]);
      const answer = answers[args[0]!] ?? { stdout: '', stderr: '', exitCode: 0 };
      return typeof answer === 'function' ? answer(fs.files) : answer;
    },
    begin: (spec) => {
      activity.kind = spec.kind;
      const handle: ActivityHandle = {
        id: 'a1',
        step: (label) => activity.steps.push(label),
        progress: () => {},
        result: () => {},
        effect: () => {},
        succeed: () => {
          activity.outcome = 'ok';
        },
        fail: (error) => {
          activity.outcome = `failed: ${error}`;
        },
      };
      return handle;
    },
  };
}

const version = { stdout: 'agent-browser 0.45.1\n', stderr: '', exitCode: 0 };

describe('versionMismatch', () => {
  test('accepts the pinned version and refuses another', () => {
    expect(versionMismatch('agent-browser 0.45.1')).toBeNull();
    expect(versionMismatch('agent-browser 0.46.0')).toContain('tested with 0.45.1');
    expect(versionMismatch('garbage')).toContain('could not read');
  });
});

describe('findInstalledChrome', () => {
  test('picks the newest installed Chrome that has an executable', () => {
    const fs = fakeFs([
      `${BROWSERS}/chrome-158.0.1.2/chrome`,
      `${BROWSERS}/chrome-159.0.8154.59/chrome`,
      `${BROWSERS}/chrome-160.0.0.1/partial-download`,
    ]);
    expect(findInstalledChrome(TOOLS, fs, 'linux')).toBe(`${BROWSERS}/chrome-159.0.8154.59/chrome`);
    expect(findInstalledChrome(TOOLS, fakeFs([]), 'linux')).toBeNull();
  });
});

describe('findSystemChrome', () => {
  test('finds an installed Google Chrome or Chromium', () => {
    expect(findSystemChrome(fakeFs(['/usr/bin/google-chrome-stable']), 'linux')).toBe(
      '/usr/bin/google-chrome-stable',
    );
    expect(findSystemChrome(fakeFs(['/usr/bin/chromium']), 'linux')).toBe('/usr/bin/chromium');
    expect(findSystemChrome(fakeFs([]), 'linux')).toBeNull();
  });
});

describe('installAgentBrowser', () => {
  test('already installed: no download and no activity', async () => {
    const d = deps(fakeFs([`${BROWSERS}/chrome-159.0.8154.59/chrome`]), { '--version': version });
    const result = await installAgentBrowser('u1', d);
    expect(result._unsafeUnwrap()).toEqual({
      binary: '/bin/agent-browser',
      chrome: `${BROWSERS}/chrome-159.0.8154.59/chrome`,
    });
    expect(d.calls.map((c) => c[0])).toEqual(['--version']);
    expect(d.activity.kind).toBeNull();
  });

  test('another version fails before any download', async () => {
    const d = deps(fakeFs([]), {
      '--version': { stdout: 'agent-browser 0.50.0', stderr: '', exitCode: 0 },
    });
    const result = await installAgentBrowser('u1', d);
    expect(result._unsafeUnwrapErr().code).toBe('browser-unavailable');
    expect(d.calls.map((c) => c[0])).toEqual(['--version']);
  });

  test('downloads Chrome with HOME at the tools directory, as an activity', async () => {
    const fs = fakeFs([]);
    const d = deps(fs, {
      '--version': version,
      install: (files) => {
        files.add(`${BROWSERS}/chrome-159.0.8154.59/chrome`);
        return { stdout: 'installed', stderr: '', exitCode: 0 };
      },
    });
    const result = await installAgentBrowser('u1', d);
    expect(result._unsafeUnwrap().chrome).toBe(`${BROWSERS}/chrome-159.0.8154.59/chrome`);
    expect(d.calls[1]).toEqual(['install', `HOME=${TOOLS}`]);
    // agent-browser hangs when its HOME does not exist.
    expect(fs.dirs).toEqual([TOOLS]);
    expect(d.activity).toEqual({
      kind: 'browser.install',
      steps: ['Downloading Chrome for Testing'],
      outcome: 'ok',
    });
  });

  test('a failed download fails the activity with doctor output', async () => {
    const d = deps(fakeFs([]), {
      '--version': version,
      install: { stdout: '', stderr: 'network unreachable', exitCode: 1 },
      doctor: { stdout: 'FAIL chrome: not installed', stderr: '', exitCode: 1 },
    });
    const error = (await installAgentBrowser('u1', d))._unsafeUnwrapErr();
    expect(error.code).toBe('browser-unavailable');
    expect(error.message).toContain('network unreachable');
    expect(error.message).toContain('FAIL chrome: not installed');
    expect(d.calls[2]?.slice(0, 3)).toEqual(['doctor', '--offline', '--quick']);
    expect(d.activity.outcome).toStartWith('failed: Could not install');
  });

  test('a configured Chrome is used as it is, never downloaded', async () => {
    const d = deps(fakeFs(['/opt/chrome']), { '--version': version });
    d.configuredChrome = () => '/opt/chrome';
    expect((await installAgentBrowser('u1', d))._unsafeUnwrap().chrome).toBe('/opt/chrome');
    expect(d.calls.map((c) => c[0])).toEqual(['--version']);

    d.configuredChrome = () => '/missing/chrome';
    expect((await installAgentBrowser('u1', d))._unsafeUnwrapErr().message).toContain(
      'FUNNY_AGENT_BROWSER_CHROME does not exist',
    );
  });

  test('a system Chrome is used instead of downloading one', async () => {
    const d = deps(fakeFs([]), {
      '--version': version,
      install: { stdout: '', stderr: 'operation timed out', exitCode: 1 },
    });
    d.systemChrome = () => '/usr/bin/google-chrome-stable';
    const result = await installAgentBrowser('u1', d);
    expect(result._unsafeUnwrap().chrome).toBe('/usr/bin/google-chrome-stable');
    expect(d.calls.map((c) => c[0])).toEqual(['--version']);
    expect(d.activity.kind).toBeNull();
  });

  test('a Chrome agent-browser already downloaded wins over the system one', async () => {
    const d = deps(fakeFs([`${BROWSERS}/chrome-159.0.8154.59/chrome`]), { '--version': version });
    d.systemChrome = () => '/usr/bin/google-chrome-stable';
    expect((await installAgentBrowser('u1', d))._unsafeUnwrap().chrome).toBe(
      `${BROWSERS}/chrome-159.0.8154.59/chrome`,
    );
  });
});
