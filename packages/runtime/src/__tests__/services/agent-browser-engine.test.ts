/**
 * Sessions on the agent-browser engine against a fake `agent-browser`
 * (openspec `agent-browser-engine`, 3.1 to 3.3): the user's host daemon and
 * attached tabs, ephemeral daemons, close and idle close, isolation between
 * users, and the read-only action policy.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { errAsync, okAsync } from 'neverthrow';

import {
  agentBrowserPaths,
  AgentBrowserEngine,
  pageDevtoolsUrl,
  type AgentBrowserSession,
} from '../../services/browser-engine/agent-browser-engine.js';
import {
  daemonSessionName,
  resetAgentBrowserBinary,
  socketDirFor,
} from '../../services/browser-engine/agent-browser.js';

let dir: string;
let callLog: string;
let failFile: string;
// Port 1: nothing listens there. 9222 is Chrome's usual remote debugging port, so a
// real connection from a test would reach the developer's own Chrome.
const CDP = 'ws://127.0.0.1:1/devtools/browser/abc';

interface Call {
  argv: string[];
  session: string;
  command: string;
  socketDir: string;
  /** The browser the session attaches to, from the environment (it may carry a token). */
  attachTo: string;
}

function calls(): Call[] {
  const lines = readFileSync(callLog, 'utf8').trim().split('\n').filter(Boolean);
  const out: Call[] = [];
  for (const line of lines) {
    const [socketDir = '', attachTo = '', ...words] = line.split('|').reverse();
    const argv = words.reverse().join('|').split(' ');
    // Opening a session also starts agent-browser's request log; not what these tests check.
    if (argv.includes('network')) continue;
    const session = argv[argv.indexOf('--session') + 1]!;
    const command = argv.find((a) => ['open', 'get', 'tab', 'close'].includes(a))!;
    const rest = argv.slice(argv.indexOf(command)).filter((a) => a !== '--json');
    out.push({
      argv,
      session,
      command: rest.slice(0, 2).join(' '),
      socketDir,
      attachTo,
    });
  }
  return out;
}

function flagValue(call: Call, flag: string): string | undefined {
  const i = call.argv.indexOf(flag);
  return i >= 0 ? call.argv[i + 1] : undefined;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-ab-engine-'));
  callLog = join(dir, 'calls.log');
  failFile = join(dir, 'fail-tab-new');
  const bin = join(dir, 'agent-browser');
  writeFileSync(
    bin,
    `#!/bin/sh
# One line per call: concurrent calls (closeAll) must not interleave halves.
echo "$*|$AGENT_BROWSER_CDP|$AGENT_BROWSER_SOCKET_DIR" >> "${callLog}"
for a in "$@"; do
  case "$a" in
    open) echo '{"success":true,"data":{"url":"about:blank","targetId":"T-open"},"error":null}'; exit 0 ;;
    get) if [ -f "${dir}/fail-get" ]; then rm "${dir}/fail-get"; echo '{"success":false,"data":null,"error":"boom"}'; exit 1; fi
         echo '{"success":true,"data":{"cdpUrl":"${CDP}"},"error":null}'; exit 0 ;;
    tab)
      case "$*" in
        *"tab new"*)
          if [ -f "${failFile}" ]; then rm "${failFile}"; echo '{"success":false,"data":null,"error":"CDP connection failed: refused"}'; exit 1; fi
          eval "last=\\\${$#}"; echo "{\\"success\\":true,\\"data\\":{\\"tabId\\":\\"t2\\",\\"targetId\\":\\"T-tab\\",\\"url\\":\\"$last\\"},\\"error\\":null}"; exit 0 ;;
        *"tab list"*) echo '{"success":true,"data":{"tabs":[{"targetId":"T-open","url":"about:blank"},{"targetId":"T-stray","url":"about:blank"},{"targetId":"T-tab","url":"https://example.com"}]},"error":null}'; exit 0 ;;
        *) echo '{"success":true,"data":null,"error":null}'; exit 0 ;;
      esac ;;
    close) echo '{"success":true,"data":null,"error":null}'; exit 0 ;;
  esac
done
echo '{"success":false,"data":null,"error":"unknown command"}'; exit 1
`,
  );
  chmodSync(bin, 0o755);
  process.env.FUNNY_AGENT_BROWSER_BIN = bin;
  resetAgentBrowserBinary();
});

afterAll(() => {
  delete process.env.FUNNY_AGENT_BROWSER_BIN;
  resetAgentBrowserBinary();
  rmSync(dir, { recursive: true, force: true });
});

let now = 1_000_000;
let running = new Set<string>();
let closedEvents: Array<{ id: string; reason: string }> = [];
/** Download watchers the engine attached: browser URL, folder, and what was asked of them. */
let watchers: Array<{ url: string; dir: string; canceled: string[]; detached: boolean }> = [];
let failWatch = false;
/** What the desktop app offers in a test: none by default. */
let embedded: { browserUrl: string; instanceId: string; profileEndpoint: string } | null = null;
let clearedProfiles: string[] = [];
let closedTargets: Array<[string, string]> = [];

function engine(): AgentBrowserEngine {
  return new AgentBrowserEngine({
    dataDir: join(dir, 'data'),
    install: () => okAsync({ binary: 'unused', chrome: '/opt/chrome/chrome' }),
    now: () => now,
    agentRunning: (threadId) => running.has(threadId),
    onClosed: (s: AgentBrowserSession, reason) => closedEvents.push({ id: s.sessionId, reason }),
    resolveEmbedded: async () => embedded ?? { reason: 'no desktop app in this test' },
    clearEmbeddedProfile: async (endpoint) => {
      clearedProfiles.push(endpoint);
    },
    closeTarget: (url, targetId) => {
      closedTargets.push([url, targetId]);
      return okAsync(undefined);
    },
    // Never the real watcher: it would connect to the fake CDP URL.
    attachTargets: () => okAsync({ detach: async () => {} }),
    attachDownloads: (url, dir) => {
      if (failWatch) return errAsync(new Error('no CDP'));
      const w = { url, dir, canceled: [] as string[], detached: false };
      watchers.push(w);
      return okAsync({
        cancel: (guid: string) => {
          w.canceled.push(guid);
          return okAsync(undefined);
        },
        detach: async () => {
          w.detached = true;
        },
      });
    },
  });
}

beforeEach(() => {
  writeFileSync(callLog, '');
  now = 1_000_000;
  running = new Set();
  closedEvents = [];
  watchers = [];
  failWatch = false;
  embedded = null;
  closedTargets = [];
  clearedProfiles = [];
});

const open = (e: AgentBrowserEngine, userId: string, sessionId: string, extra = {}) =>
  e.open(userId, sessionId, {
    threadId: sessionId.startsWith('thread:') ? sessionId.slice(7) : null,
    url: 'https://example.com',
    origin: 'agent',
    ...extra,
  });

describe('persistent sessions', () => {
  test("the first one starts the user's host on its profile, then opens a pinned tab", async () => {
    const e = engine();
    const session = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    const paths = agentBrowserPaths('u1', join(dir, 'data'));

    const [hostOpen, cdpUrl, tabNew, tabList, strayClose] = calls();
    expect(hostOpen!.session).toBe('host');
    expect(hostOpen!.command).toBe('open about:blank');
    expect(flagValue(hostOpen!, '--profile')).toBe(paths.profile);
    expect(flagValue(hostOpen!, '--download-path')).toBe(paths.downloads);
    expect(flagValue(hostOpen!, '--executable-path')).toBe('/opt/chrome/chrome');
    expect(hostOpen!.argv).not.toContain('--idle-timeout');
    expect(cdpUrl!.command).toBe('get cdp-url');

    expect(tabNew!.session).toBe(daemonSessionName('thread:t1'));
    expect(tabNew!.command).toBe('tab new');
    expect(tabNew!.attachTo).toBe(CDP);
    expect(tabNew!.argv).toContain('--pin-tab');
    expect(tabNew!.argv).toContain('--content-boundaries');
    expect(tabNew!.argv).toContain('--no-auto-dialog');
    expect(flagValue(tabNew!, '--max-output')).toBe('40000');
    expect(tabNew!.argv).not.toContain('--profile');
    expect(tabNew!.argv).not.toContain('--action-policy');

    // The blank tab the attach left behind is closed from the host; the host's own tab stays.
    expect(`${tabList!.session} ${tabList!.command}`).toBe('host tab list');
    expect(strayClose!.session).toBe('host');
    expect(strayClose!.argv.slice(strayClose!.argv.indexOf('tab'))).toEqual([
      'tab',
      'close',
      'T-stray',
    ]);
    expect(calls()).toHaveLength(5);

    expect(session).toMatchObject({
      cdpUrl: CDP,
      persistent: true,
      targetId: 'T-tab',
      url: 'https://example.com',
      threadId: 't1',
    });
  });

  test('a second session of the same user reuses the host', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    writeFileSync(callLog, '');
    await open(e, 'u1', 'thread:t2');
    const sessions = calls().map((c) => `${c.session} ${c.command}`);
    expect(sessions).toEqual([
      `${daemonSessionName('thread:t2')} tab new`,
      'host tab list',
      'host tab close',
    ]);
  });

  test('opening the same id again returns the open session without a command', async () => {
    const e = engine();
    const first = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    writeFileSync(callLog, '');
    expect((await open(e, 'u1', 'thread:t1'))._unsafeUnwrap()).toBe(first);
    expect(calls()).toEqual([]);
  });

  test("restarts the user's Chrome once when it went away", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    writeFileSync(failFile, '');
    writeFileSync(callLog, '');
    expect((await open(e, 'u1', 'thread:t2')).isOk()).toBe(true);
    expect(calls().map((c) => `${c.session} ${c.command}`)).toEqual([
      `${daemonSessionName('thread:t2')} tab new`,
      'host open about:blank',
      'host get cdp-url',
      `${daemonSessionName('thread:t2')} tab new`,
      'host tab list',
      'host tab close',
    ]);
  });

  test('a host that started but gave no CDP URL is closed, not left holding the profile', async () => {
    const e = engine();
    writeFileSync(join(dir, 'fail-get'), '');
    expect((await open(e, 'u9', 'thread:t9')).isErr()).toBe(true);
    await Bun.sleep(50);
    expect(calls().map((c) => `${c.session} ${c.command}`)).toEqual([
      'host open about:blank',
      'host get cdp-url',
      'host close',
    ]);
  });

  test('two opens of one user at once attach one after the other', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t0');
    writeFileSync(callLog, '');
    const [a, b] = await Promise.all([open(e, 'u1', 'thread:ta'), open(e, 'u1', 'thread:tb')]);
    expect(a.isOk() && b.isOk()).toBe(true);
    expect(calls().map((c) => `${c.session} ${c.command}`)).toEqual([
      `${daemonSessionName('thread:ta')} tab new`,
      'host tab list',
      'host tab close',
      `${daemonSessionName('thread:tb')} tab new`,
      'host tab list',
      'host tab close',
    ]);
  });

  test('closing closes the tab, then the daemon; the last one closes the host', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    await open(e, 'u1', 'thread:t2');
    writeFileSync(callLog, '');
    await e.close('u1', 'thread:t1', 'closed');
    const d1 = daemonSessionName('thread:t1');
    expect(calls().map((c) => `${c.session} ${c.command}`)).toEqual([
      `${d1} tab close`,
      `${d1} close`,
    ]);
    writeFileSync(callLog, '');
    await e.close('u1', 'thread:t2', 'closed');
    expect(
      calls()
        .map((c) => `${c.session} ${c.command}`)
        .at(-1),
    ).toBe('host close');
    expect(e.get('u1', 'thread:t2')).toBeNull();
  });
});

describe('ephemeral sessions', () => {
  test('get their own Chrome without a profile and never start the host', async () => {
    const e = engine();
    const session = (await open(e, 'u1', 'panel-1', { ephemeral: true }))._unsafeUnwrap();
    const [only, cdp, ...rest] = calls();
    expect(rest).toEqual([]);
    // Its own Chrome's DevTools URL, for the panel's ChromeSession.
    expect(`${cdp!.session} ${cdp!.command}`).toBe(`${daemonSessionName('panel-1')} get cdp-url`);
    expect(session.cdpUrl).toBe(CDP);
    expect(only!.session).toBe(daemonSessionName('panel-1'));
    expect(only!.command).toBe('open https://example.com');
    expect(flagValue(only!, '--executable-path')).toBe('/opt/chrome/chrome');
    expect(only!.argv).not.toContain('--profile');
    expect(only!.attachTo).toBe('');
    expect(session.persistent).toBe(false);

    writeFileSync(callLog, '');
    await e.close('u1', 'panel-1', 'closed');
    expect(calls().map((c) => c.command)).toEqual(['close']);
  });
});

describe('isolation between users (3.2)', () => {
  test('two users get their own socket directory (0700), profile and downloads', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    await open(e, 'u2', 'thread:t2');
    const data = join(dir, 'data');
    const byUser = (userId: string) =>
      calls().filter((c) => c.socketDir === socketDirFor({ userId, dataDir: data }));
    expect(byUser('u1').length).toBeGreaterThan(0);
    expect(byUser('u2').length).toBeGreaterThan(0);
    expect(byUser('u1').length + byUser('u2').length).toBe(calls().length);
    for (const userId of ['u1', 'u2']) {
      expect(statSync(socketDirFor({ userId, dataDir: data })).mode & 0o777).toBe(0o700);
    }
    const a = agentBrowserPaths('u1', data);
    const b = agentBrowserPaths('u2', data);
    expect(a.profile).not.toBe(b.profile);
    expect(a.downloads).not.toBe(b.downloads);
    const hostProfile = (userId: string) =>
      flagValue(
        byUser(userId).find((c) => c.session === 'host')!,
        '--profile',
      );
    expect(hostProfile('u1')).toBe(a.profile);
    expect(hostProfile('u2')).toBe(b.profile);
  });

  test("another user's session id never reaches its daemon", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    writeFileSync(callLog, '');
    const result = await open(e, 'u2', 'thread:t1');
    expect(result._unsafeUnwrapErr().code).toBe('no-browser-session');
    expect(e.get('u2', 'thread:t1')).toBeNull();
    await e.close('u2', 'thread:t1', 'closed');
    expect(calls()).toEqual([]);
    expect(e.get('u1', 'thread:t1')).not.toBeNull();
  });
});

describe('read-only threads (3.3)', () => {
  test('run under a policy that denies downloads and uploads', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:ro', { readOnly: true });
    const policy = agentBrowserPaths('u1', join(dir, 'data')).readOnlyPolicy;
    const tabNew = calls().find((c) => c.command === 'tab new')!;
    expect(flagValue(tabNew, '--action-policy')).toBe(policy);
    expect(JSON.parse(readFileSync(policy, 'utf8'))).toEqual({
      default: 'allow',
      deny: ['download', 'upload'],
    });
    expect(statSync(policy).mode & 0o777).toBe(0o600);
  });

  test('other threads get no policy', async () => {
    const e = engine();
    await open(e, 'u3', 'thread:rw');
    expect(calls().some((c) => c.argv.includes('--action-policy'))).toBe(false);
    expect(existsSync(agentBrowserPaths('u3', join(dir, 'data')).readOnlyPolicy)).toBe(false);
  });
});

describe('touch (4.3)', () => {
  test("keeps a session's daemon alive at most once per interval, and only for its owner", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    writeFileSync(callLog, '');
    e.touch('u2', 'thread:t1');
    e.touch('u1', 'thread:t1');
    e.touch('u1', 'thread:t1');
    await Bun.sleep(50);
    expect(calls().map((c) => `${c.session} ${c.command}`)).toEqual([
      `${daemonSessionName('thread:t1')} get url`,
    ]);
    now += 11 * 60_000;
    e.touch('u1', 'thread:t1');
    await Bun.sleep(50);
    expect(calls()).toHaveLength(2);
  });
});

describe('idle close', () => {
  test('closes an idle thread session, but not while its agent runs', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    now += 6 * 60_000;
    running.add('t1');
    await e.reap();
    expect(e.get('u1', 'thread:t1')).not.toBeNull();

    running.clear();
    now += 6 * 60_000;
    await e.reap();
    expect(e.get('u1', 'thread:t1')).toBeNull();
    expect(closedEvents).toEqual([{ id: 'thread:t1', reason: 'idle' }]);
  });

  test('closeAll closes every session and host', async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    await open(e, 'u2', 'panel-2', { ephemeral: true });
    writeFileSync(callLog, '');
    await e.closeAll();
    const closes = calls().map((c) => `${c.session} ${c.command}`);
    expect(closes).toContain('host close');
    expect(closes).toContain(`${daemonSessionName('panel-2')} close`);
    expect(e.get('u1', 'thread:t1')).toBeNull();
  });
});

describe('pageDevtoolsUrl', () => {
  test('turns the browser URL into the page URL of a tab', () => {
    expect(pageDevtoolsUrl(CDP, 'T1')).toBe('ws://127.0.0.1:1/devtools/page/T1');
    expect(pageDevtoolsUrl('ws://evil.test:9222/devtools/browser/x', 'T1')).toBeNull();
  });
});

describe('downloads (5.4)', () => {
  test("the user's Chrome is watched once, into the user's downloads folder", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    await open(e, 'u1', 'thread:t2');
    expect(watchers).toEqual([
      {
        url: CDP,
        dir: agentBrowserPaths('u1', join(dir, 'data')).downloads,
        canceled: [],
        detached: false,
      },
    ]);
    await e.close('u1', 'thread:t1', 'closed');
    expect(watchers[0]!.detached).toBe(false);
    await e.close('u1', 'thread:t2', 'closed');
    expect(watchers[0]!.detached).toBe(true);
  });

  test("an ephemeral session's own Chrome is watched and released with it", async () => {
    const e = engine();
    await open(e, 'u1', 'panel-1', { ephemeral: true });
    expect(watchers).toHaveLength(1);
    await e.close('u1', 'panel-1', 'closed');
    expect(watchers[0]!.detached).toBe(true);
  });

  test("a cancel reaches only the user's own browsers", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    await open(e, 'u2', 'thread:t2');
    e.cancelDownload('u1', 'g1');
    await Bun.sleep(10);
    expect(watchers.map((w) => w.canceled)).toEqual([['g1'], []]);
  });

  test('a browser whose downloads cannot be watched still opens', async () => {
    failWatch = true;
    const e = engine();
    expect((await open(e, 'u1', 'thread:t1')).isOk()).toBe(true);
  });
});

describe('popups (5.6)', () => {
  test('switchTab moves the session daemon to a tab; closing closes the tabs behind it', async () => {
    const e = engine();
    const s = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    s.backgroundTargets.push('T-tab');
    expect((await e.switchTab('u1', 'thread:t1', 'T-pop')).isOk()).toBe(true);
    expect(s.targetId).toBe('T-pop');
    writeFileSync(callLog, '');
    await e.close('u1', 'thread:t1', 'closed');
    const d = daemonSessionName('thread:t1');
    expect(
      calls()
        .map((c) => `${c.session} ${c.argv.slice(c.argv.indexOf('tab')).join(' ')}`)
        .slice(0, 2),
    ).toEqual([`${d} tab close T-tab`, `${d} tab close`]);
  });

  test("a session's background tabs are never closed as stray blank tabs", async () => {
    const e = engine();
    const s = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    // A popup that is still blank while it loads, behind the session.
    s.backgroundTargets.push('T-stray');
    writeFileSync(callLog, '');
    await open(e, 'u1', 'thread:t2');
    expect(calls().some((c) => c.argv.includes('T-stray'))).toBe(false);
  });

  test("switchTab refuses another user's session", async () => {
    const e = engine();
    await open(e, 'u1', 'thread:t1');
    expect((await e.switchTab('u2', 'thread:t1', 'T-x'))._unsafeUnwrapErr().code).toBe(
      'no-browser-session',
    );
  });
});

describe('embedded mode (7.3)', () => {
  const RELAY = 'ws://127.0.0.1:44457/tok/profile/abc/devtools/browser/xyz';

  test('a persistent session opens a tab of the desktop app, with no headless host', async () => {
    embedded = {
      browserUrl: RELAY,
      instanceId: 'app-1',
      profileEndpoint: 'http://127.0.0.1:44457/tok/profile/abc',
    };
    const e = engine();
    const s = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    const seen = calls();
    expect(seen.some((c) => c.session === 'host')).toBe(false);
    const tabNew = seen.find((c) => c.command === 'tab new')!;
    expect(tabNew.attachTo).toBe(RELAY);
    // The relay's URL holds its token: no command line shows it.
    expect(seen.some((c) => c.argv.join(' ').includes('/tok/'))).toBe(false);
    expect(tabNew.argv).toContain('--pin-tab');
    expect(s).toMatchObject({ mode: 'embedded', desktopInstanceId: 'app-1', cdpUrl: RELAY });
    expect(e.headlessReasonFor('u1')).toBeNull();
    // The stray blank tab of the attach is closed by the session's own daemon.
    expect(
      seen.some((c) => c.session === daemonSessionName('thread:t1') && c.argv.includes('T-stray')),
    ).toBe(true);
    expect(watchers.map((w) => w.url)).toEqual([RELAY]);
  });

  test('closing an embedded session closes its tab through CDP, then releases the watchers', async () => {
    embedded = {
      browserUrl: RELAY,
      instanceId: 'app-1',
      profileEndpoint: 'http://127.0.0.1:44457/tok/profile/abc',
    };
    const e = engine();
    const s = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    s.backgroundTargets.push('T-pop');
    writeFileSync(callLog, '');
    await e.close('u1', 'thread:t1', 'closed');
    expect(closedTargets).toEqual([
      [RELAY, 'T-pop'],
      [RELAY, 'T-tab'],
    ]);
    expect(calls().map((c) => c.command)).toEqual(['close']);
    expect(watchers[0]!.detached).toBe(true);
  });

  test('without the desktop app it is headless, and says why', async () => {
    const e = engine();
    const s = (await open(e, 'u1', 'thread:t1'))._unsafeUnwrap();
    expect(s.mode).toBe('headless');
    expect(e.headlessReasonFor('u1')).toBe('no desktop app in this test');
  });

  test('an ephemeral session always gets its own Chrome', async () => {
    embedded = {
      browserUrl: RELAY,
      instanceId: 'app-1',
      profileEndpoint: 'http://127.0.0.1:44457/tok/profile/abc',
    };
    const e = engine();
    const s = (await open(e, 'u1', 'panel-1', { ephemeral: true }))._unsafeUnwrap();
    expect(s.mode).toBe('headless');
    expect(calls().some((c) => c.attachTo === RELAY)).toBe(false);
  });

  test("the panel's page URL keeps the relay's profile path", () => {
    expect(pageDevtoolsUrl(RELAY, 'T1')).toBe(
      'ws://127.0.0.1:44457/tok/profile/abc/devtools/page/T1',
    );
    // The relay's own browser URL names no browser id.
    expect(pageDevtoolsUrl('ws://127.0.0.1:44457/tok/profile/abc/devtools/browser', 'T2')).toBe(
      'ws://127.0.0.1:44457/tok/profile/abc/devtools/page/T2',
    );
  });

  test("clearing the profile clears the desktop app's profile too", async () => {
    embedded = {
      browserUrl: RELAY,
      instanceId: 'app-1',
      profileEndpoint: 'http://127.0.0.1:44457/tok/profile/abc',
    };
    await engine().clearProfile('u1');
    expect(clearedProfiles).toEqual(['http://127.0.0.1:44457/tok/profile/abc']);
  });
});
