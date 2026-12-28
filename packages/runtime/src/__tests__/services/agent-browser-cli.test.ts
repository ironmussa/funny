/**
 * The agent-browser adapter against a fake binary: argument building, the
 * per-user socket directory and environment, error mapping, timeouts, and
 * output that is not the expected JSON (openspec `agent-browser-engine`, 2.1).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { z } from 'zod';

import {
  boxDataSchema,
  fullSnapshotDataSchema,
} from '../../services/browser-engine/agent-browser-schemas.js';
import {
  agentBrowserError,
  bundledAgentBrowserBinary,
  daemonSessionName,
  resetAgentBrowserBinary,
  resolveAgentBrowserBinary,
  runAgentBrowser,
  socketDirFor,
  userBrowserDir,
} from '../../services/browser-engine/agent-browser.js';

let dir: string;
let callLog: string;
let modeFile: string;
let stdinFile: string;

function setMode(mode: string): void {
  writeFileSync(modeFile, mode);
}

function lastCall(): { argv: string; env: string } {
  const [argv = '', env = ''] = readFileSync(callLog, 'utf8').trim().split('\n').slice(-2);
  return { argv, env };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-ab-test-'));
  callLog = join(dir, 'calls.log');
  modeFile = join(dir, 'mode');
  stdinFile = join(dir, 'stdin');
  const bin = join(dir, 'agent-browser');
  const snapshot = JSON.stringify({
    success: true,
    data: {
      lifecycle: { launched: false },
      snapshot: { kind: 'full', revision: 1, tree: '- button "Go" [ref=e1]', refs: {} },
    },
    error: null,
  });
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$*" >> "${callLog}"
echo "$AGENT_BROWSER_SOCKET_DIR|$AGENT_BROWSER_NAMESPACE" >> "${callLog}"
case "$(cat "${modeFile}")" in
  snapshot) echo 'warning: something'; echo '${snapshot}' ;;
  stale) echo '{"success":false,"data":null,"error":"Unknown ref: e3"}'; exit 1 ;;
  launch) echo '{"success":false,"data":null,"error":"driver_failed_to_start: Auto-launch failed"}'; exit 1 ;;
  garbage) echo 'panic: not json'; exit 101 ;;
  batch) cat > "${stdinFile}"; echo '[{"index":0,"success":true,"result":{"typed":1},"error":null}]' ;;
  batchstale) cat >/dev/null; echo '[{"index":0,"success":false,"result":null,"error":"Unknown ref: e3"}]'; exit 1 ;;
  shape) echo '{"success":true,"data":{"x":"nope"},"error":null}' ;;
  slow) sleep 5 ;;
esac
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

beforeEach(() => {
  writeFileSync(callLog, '');
});

const user = () => ({ userId: 'user-1', dataDir: join(dir, 'data') });

describe('runAgentBrowser', () => {
  test('builds the argv with the session and --json before the flags and the command, and returns parsed data', async () => {
    setMode('snapshot');
    const session = daemonSessionName('thread:t1');
    const result = await runAgentBrowser(['snapshot', '-i'], fullSnapshotDataSchema, {
      user: user(),
      session,
      flags: ['--max-output', '40000'],
    });
    expect(result._unsafeUnwrap().snapshot).toEqual({
      kind: 'full',
      revision: 1,
      tree: '- button "Go" [ref=e1]',
    });
    expect(lastCall().argv).toBe(`--session ${session} --json --max-output 40000 snapshot -i`);
  });

  test("points the CLI at the user's own 0700 socket directory", async () => {
    setMode('snapshot');
    await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, { user: user(), session: 'host' });
    const sockDir = socketDirFor(user());
    expect(lastCall().env).toBe(`${sockDir}|funny`);
    expect(statSync(sockDir).mode & 0o777).toBe(0o700);
  });

  test('maps an unknown ref to stale-ref', async () => {
    setMode('stale');
    const result = await runAgentBrowser(['click', '@e3'], z.unknown(), {
      user: user(),
      session: 'host',
    });
    expect(result._unsafeUnwrapErr().code).toBe('stale-ref');
  });

  test('maps a failed Chrome start to browser-unavailable', async () => {
    setMode('launch');
    const result = await runAgentBrowser(['open', 'about:blank'], z.unknown(), {
      user: user(),
      session: 'host',
    });
    expect(result._unsafeUnwrapErr().code).toBe('browser-unavailable');
  });

  test('fails when the output has no JSON envelope', async () => {
    setMode('garbage');
    const result = await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, {
      user: user(),
      session: 'host',
    });
    const error = result._unsafeUnwrapErr();
    expect(error.code).toBe('action-failed');
    expect(error.message).toContain('exit 101');
  });

  test('fails closed on data in an unexpected shape', async () => {
    setMode('shape');
    const result = await runAgentBrowser(['get', 'box', '@e1'], boxDataSchema, {
      user: user(),
      session: 'host',
    });
    expect(result._unsafeUnwrapErr().message).toContain('unexpected shape');
  });

  test('times out', async () => {
    setMode('slow');
    const result = await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, {
      user: user(),
      session: 'host',
      timeoutMs: 200,
    });
    expect(result._unsafeUnwrapErr().code).toBe('action-timeout');
  });

  test('refuses a session name the runner did not build', async () => {
    const result = await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, {
      user: user(),
      session: 'a b;rm',
    });
    expect(result._unsafeUnwrapErr().code).toBe('invalid-arguments');
    expect(readFileSync(callLog, 'utf8')).toBe('');
  });

  test('refuses a socket path that does not fit sun_path', async () => {
    const result = await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, {
      user: { userId: 'u', dataDir: join(dir, 'x'.repeat(120)) },
      session: 'host',
    });
    expect(result._unsafeUnwrapErr().code).toBe('browser-unavailable');
  });

  test('is unavailable without a binary', async () => {
    process.env.FUNNY_AGENT_BROWSER_BIN = join(dir, 'missing');
    resetAgentBrowserBinary();
    try {
      const result = await runAgentBrowser(['snapshot'], fullSnapshotDataSchema, {
        user: user(),
        session: 'host',
      });
      expect(result._unsafeUnwrapErr().code).toBe('browser-unavailable');
    } finally {
      process.env.FUNNY_AGENT_BROWSER_BIN = join(dir, 'agent-browser');
      resetAgentBrowserBinary();
    }
  });
});

describe('binary resolution', () => {
  test('regression: a binary installed after a miss is found without a restart', () => {
    // The runner cached "not installed", so a `bun install` after a pull left
    // every browser tool failing until the runner restarted.
    const binDir = mkdtempSync(join(tmpdir(), 'funny-ab-late-'));
    const late = join(binDir, 'agent-browser');
    const previous = process.env.FUNNY_AGENT_BROWSER_BIN;
    process.env.FUNNY_AGENT_BROWSER_BIN = late;
    resetAgentBrowserBinary();
    try {
      expect(resolveAgentBrowserBinary()).toBeNull();
      writeFileSync(late, '', { mode: 0o755 });
      expect(resolveAgentBrowserBinary()).toBe(late);
    } finally {
      process.env.FUNNY_AGENT_BROWSER_BIN = previous;
      resetAgentBrowserBinary();
      rmSync(binDir, { recursive: true, force: true });
    }
  });
});

describe('names', () => {
  test('two users get different directories; session names are short and stable', () => {
    expect(userBrowserDir('a', '/d')).not.toBe(userBrowserDir('b', '/d'));
    expect(daemonSessionName('thread:t1')).toBe(daemonSessionName('thread:t1'));
    expect(daemonSessionName('thread:t1')).toMatch(/^s[0-9a-f]{12}$/);
  });

  test('a tab_gone or a dead Chrome reads as no browser session', () => {
    expect(agentBrowserError('tab_gone: the bound tab was closed').code).toBe('no-browser-session');
    expect(agentBrowserError('CDP connection failed: refused').code).toBe('no-browser-session');
  });

  test('uses the bundled native binary only when it exists and is executable', () => {
    const pkg = mkdtempSync(join(tmpdir(), 'funny-ab-pkg-'));
    const none = () => null;
    try {
      expect(bundledAgentBrowserBinary(pkg, 'linux', 'x64', none)).toBeNull();
      const binDir = join(pkg, 'bin');
      mkdirSync(binDir);
      const native = join(binDir, 'agent-browser-linux-x64');
      writeFileSync(native, '');
      expect(bundledAgentBrowserBinary(pkg, 'linux', 'x64', none)).toBeNull();
      chmodSync(native, 0o755);
      expect(bundledAgentBrowserBinary(pkg, 'linux', 'x64', none)).toBe(native);
    } finally {
      rmSync(pkg, { recursive: true, force: true });
    }
  });

  test('falls back to the platform package when the postinstall did not run', () => {
    const pkg = mkdtempSync(join(tmpdir(), 'funny-ab-pkg-'));
    try {
      const platformDir = join(pkg, 'cli-linux-x64-musl');
      mkdirSync(join(platformDir, 'bin'), { recursive: true });
      const native = join(platformDir, 'bin', 'agent-browser');
      writeFileSync(native, '', { mode: 0o755 });
      const asked: string[] = [];
      const resolve = (target: string) => {
        asked.push(target);
        return target === 'linux-x64-musl' ? platformDir : null;
      };
      expect(bundledAgentBrowserBinary(pkg, 'linux', 'x64', resolve)).toBe(native);
      expect(asked).toEqual(['linux-x64-gnu', 'linux-x64-musl']);
    } finally {
      rmSync(pkg, { recursive: true, force: true });
    }
  });
});

describe('text typed into a page', () => {
  const type = () =>
    runAgentBrowser(['fill', '@e3', '--', 'hunter2 "x"'], z.object({ typed: z.number() }), {
      user: user(),
      session: 'host',
      flags: ['--observe'],
      privateArgs: true,
    });

  test('goes in on standard input, never on the command line', async () => {
    setMode('batch');
    expect((await type())._unsafeUnwrap()).toEqual({ typed: 1 });
    expect(lastCall().argv).toBe('--session host --json --observe batch --omit-command');
    expect(JSON.parse(readFileSync(stdinFile, 'utf8'))).toEqual([
      ['fill', '@e3', '--', 'hunter2 "x"'],
    ]);
  });

  test('that is refused gives the same error as any other command', async () => {
    setMode('batchstale');
    expect((await type())._unsafeUnwrapErr().code).toBe('stale-ref');
  });
});

describe('--json and the -- boundary', () => {
  test('text after -- never carries the --json flag', async () => {
    setMode('snapshot');
    await runAgentBrowser(['fill', '@e1', '--', '-text'], z.unknown(), {
      user: user(),
      session: 'host',
    });
    expect(lastCall().argv.endsWith('fill @e1 -- -text')).toBe(true);
  });
});
