/**
 * funny_desktop: the tree the agent reads, the CLI's errors as stable codes,
 * the tools against a fake agent-desktop binary (refs from the latest
 * snapshot only, one thread per desktop, the panel's events), and which
 * threads get the server at all.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
  vi,
} from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const emitToUser = vi.fn();
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const getProfile = vi.fn();
mock.module('../../services/service-registry.js', () => ({
  getServices: () => ({ profile: { getProfile } }),
}));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser } }));

import { SANDBOX_VARIANT_ENV } from '@funny/shared/sandbox-variant';

import { stopAgentMcpHttp } from '../../services/agent-mcp-http.js';
import { withDesktopMcpServer } from '../../services/agent-startup/agent-profile.js';
import { binaryPlistString } from '../../services/desktop-automation/binary-plist.js';
import {
  installedApps,
  parseDesktopEntry,
} from '../../services/desktop-automation/desktop-apps.js';
import {
  bundledBinary,
  envelopeError,
  overlayCapableBinary,
  parseEnvelope,
  resetDesktopBinary,
} from '../../services/desktop-automation/desktop-cli.js';
import {
  ambiguousShotError,
  desktopAct,
  desktopLaunch,
  desktopSnapshot,
  desktopThreadsOf,
  releaseDesktopThread,
  resetDesktopTools,
  screenshotPlan,
  snapshotHint,
} from '../../services/desktop-automation/desktop-tools.js';
import {
  hasHiddenWebContent,
  renderTree,
  snapshotIdOf,
} from '../../services/desktop-automation/desktop-tree.js';
import { canUseDesktop } from '../../services/thread-context.js';

const TREE = {
  role: 'window',
  name: 'Calculator',
  children: [
    {
      role: 'group',
      children: [
        {
          role: 'button',
          name: '7',
          ref_id: '@snapA:e1',
          available_actions: ['Click', 'SetFocus'],
        },
        { role: 'textfield', ref_id: '@snapA:e2', value: '15', states: ['focused'] },
      ],
    },
  ],
};

describe('renderTree', () => {
  test('one line per meaningful node, wrappers fold away', () => {
    const { text, refs, truncated } = renderTree(TREE, 10_000);
    expect(text).toBe(
      [
        '- window "Calculator"',
        '  - button "7" [ref=@snapA:e1] {Click}',
        '  - textfield [ref=@snapA:e2] value="15" (focused)',
      ].join('\n'),
    );
    expect(refs.get('@snapA:e1')).toEqual({ role: 'button', name: '7' });
    expect(truncated).toBe(false);
  });

  test('caps the text and says how to narrow it', () => {
    const { text, truncated } = renderTree(TREE, 30);
    expect(truncated).toBe(true);
    expect(text).toContain('[truncated');
  });

  test('snapshotIdOf reads qualified refs only', () => {
    expect(snapshotIdOf('@snapA:e12')).toBe('snapA');
    expect(snapshotIdOf('@e12')).toBeNull();
  });
});

/** A browser window: its own toolbar has a ref, the page lives under a document. */
function browserTree(page: object[]) {
  return {
    role: 'window',
    name: 'Vultr - Google Chrome',
    children: [
      { role: 'textfield', name: 'Address and search bar', ref_id: '@snapB:e1' },
      { role: 'document', children: [{ role: 'group', children: [] }] },
      { role: 'group', children: [{ role: 'document', children: page }] },
    ],
  };
}

describe('hidden web content', () => {
  test('a browser whose documents are all empty hides its page', () => {
    const tree = browserTree([{ role: 'group' }]);
    expect(hasHiddenWebContent(tree)).toBe(true);
    // It has a ref (the address bar), so the zero-refs hint alone never fired.
    expect(snapshotHint(tree, 1)).toContain('chrome://accessibility');
  });

  test('a page with content in one document is shown', () => {
    const tree = browserTree([{ role: 'button', name: 'Sign in', ref_id: '@snapB:e2' }]);
    expect(hasHiddenWebContent(tree)).toBe(false);
    expect(snapshotHint(tree, 2)).toBe('');
  });

  test('a window without documents is not a browser', () => {
    expect(hasHiddenWebContent(TREE)).toBe(false);
    expect(snapshotHint(TREE, 2)).toBe('');
    expect(snapshotHint({ role: 'window' }, 0)).toContain('No actionable elements');
  });
});

describe('envelopes', () => {
  test('parses the last JSON line', () => {
    expect(parseEnvelope('noise\n{"ok":true,"data":{"a":1}}\n')).toEqual({
      ok: true,
      data: { a: 1 },
    });
    expect(parseEnvelope('not json')).toBeNull();
  });

  test('maps CLI codes and keeps the suggestion', () => {
    const error = envelopeError({
      code: 'STALE_REF',
      message: 'gone',
      suggestion: 'snapshot again',
      disposition: { retry: 'safe' },
    });
    expect(error.code).toBe('stale-ref');
    expect(error.message).toContain('snapshot again');
    expect(envelopeError({ code: 'WEIRD' }).code).toBe('action-failed');
  });
});

// The fake agent-desktop is a shebang script, which Windows cannot spawn as a binary.
describe('desktop_screenshot of one window', () => {
  test('windowId captures that window through the CLI, on Windows too', () => {
    expect(screenshotPlan({ app: 'Chrome', windowId: 'w-1' }, 'win32')).toMatchObject({
      kind: 'cli',
      target: ['--window-id', 'w-1'],
      oneWindow: true,
    });
    expect(screenshotPlan({ windowId: 'w-1' }, 'darwin', undefined)).toMatchObject({
      kind: 'cli',
      target: ['--window-id', 'w-1'],
    });
  });

  test('app alone: by name on Windows, the picker elsewhere, the screen without either', () => {
    expect(screenshotPlan({ app: 'Chrome' }, 'win32')).toMatchObject({
      kind: 'cli',
      target: ['--app', 'Chrome'],
    });
    expect(screenshotPlan({ app: 'Chrome' }, 'linux', 'x11')).toEqual({
      kind: 'picker',
      app: 'Chrome',
      pick: undefined,
    });
    expect(screenshotPlan({}, 'win32')).toMatchObject({
      kind: 'cli',
      target: [],
      oneWindow: false,
    });
  });

  test('in a sandbox an app is captured by name: nobody could answer the picker', () => {
    expect(screenshotPlan({ app: 'electron' }, 'linux', 'x11', true)).toMatchObject({
      kind: 'cli',
      target: ['--app', 'electron'],
    });
  });

  test('Wayland refuses a windowId: only the picker hands over a window', () => {
    const plan = screenshotPlan({ windowId: 'w-1' }, 'linux', 'wayland');
    expect(plan.kind).toBe('refused');
  });

  test('an ambiguous app says to pass a windowId, never to quit the other windows', () => {
    const cli = envelopeError({
      code: 'AMBIGUOUS_TARGET',
      message: "Multiple application instances matched 'Chrome'",
      suggestion: 'Quit all but one instance yourself (list-apps shows them), then retry',
    });
    const error = ambiguousShotError('Chrome', cli);
    expect(error.code).toBe('ambiguous-target');
    expect(error.message).toContain('desktop_list_windows');
    expect(error.message).toContain('windowId');
    expect(error.message).not.toContain('Quit all');
    const other = { code: 'action-failed' as const, message: 'x' };
    expect(ambiguousShotError('Chrome', other)).toBe(other);
  });
});

const cannotRunScriptFixture = process.platform === 'win32';

describe('tools against a fake agent-desktop', () => {
  let dir: string;
  let callLog: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'funny-desktop-test-'));
    callLog = join(dir, 'calls.log');
    const bin = join(dir, 'agent-desktop');
    writeFileSync(
      bin,
      `#!/bin/sh
echo "$*" >> "${callLog}"
case "$1" in
  snapshot) echo '${JSON.stringify({ ok: true, data: { snapshot_id: 'snapA', app: 'calc', window: { title: 'Calculator' }, tree: TREE } })}' ;;
  click) echo '{"ok":true,"data":{"disposition":{"delivery":"delivered_unverified"}}}' ;;
  session) echo '{"ok":true,"data":{"session_id":"sess1"}}' ;;
  cursor-overlay) echo '{"ok":true,"data":{"rendered":true}}' ;;
  set-value) echo '{"ok":false,"error":{"code":"POLICY_DENIED","message":"no"}}'; exit 1 ;;
  *) echo '{"ok":true,"data":{}}' ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    process.env.FUNNY_AGENT_DESKTOP_BIN = bin;
    resetDesktopBinary();
  });

  afterAll(() => {
    delete process.env.FUNNY_AGENT_DESKTOP_BIN;
    resetDesktopBinary();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetDesktopTools();
    emitToUser.mockClear();
    writeFileSync(callLog, '');
  });

  const ctx = { userId: 'u1', threadId: 't1' };

  async function waitForCall(command: string): Promise<void> {
    for (let i = 0; i < 50 && !readFileSync(callLog, 'utf8').includes(command); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  test.skipIf(cannotRunScriptFixture)(
    'snapshot then click a ref from it; the panel hears both',
    async () => {
      const snap = await desktopSnapshot(ctx, { app: 'calc' });
      expect(snap.isOk()).toBe(true);
      expect(snap._unsafeUnwrap()[0]).toMatchObject({ type: 'text' });

      const click = await desktopAct(ctx, { action: 'click', ref: '@snapA:e1' });
      expect(click.isOk()).toBe(true);
      expect(readFileSync(callLog, 'utf8')).toContain('click @snapA:e1');

      const actions = emitToUser.mock.calls.map((c) => c[1]);
      expect(actions.map((e) => e.type)).toEqual([
        'desktop-session:action',
        'desktop-session:action',
      ]);
      expect(actions[1].data).toMatchObject({ threadId: 't1', tool: 'act', ok: true, seq: 2 });
      expect(actions[1].data.label).toBe('click button "7"');
      expect(emitToUser.mock.calls[0][0]).toBe('u1');
    },
  );

  describe.skipIf(process.platform !== 'linux')('desktop_launch', () => {
    const dataHome = process.env.XDG_DATA_HOME;
    const entry = (name: string, exec: string, extra = '') =>
      `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec}\n${extra}`;
    let apps: string;

    beforeAll(() => {
      process.env.XDG_DATA_HOME = join(dir, 'data');
      apps = join(dir, 'data', 'applications');
      mkdirSync(apps, { recursive: true });
      writeFileSync(join(apps, 'org.test.Calc.desktop'), entry('Test Calc', 'test-calc %U'));
      writeFileSync(join(apps, 'test-term.desktop'), entry('Test Term', '/usr/bin/xterm'));
      writeFileSync(join(apps, 'test-top.desktop'), entry('Test Top', 'top', 'Terminal=true\n'));
    });

    afterAll(() => {
      if (dataHome === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = dataHome;
    });

    test.skipIf(cannotRunScriptFixture)('opens an installed app by its name', async () => {
      const result = await desktopLaunch(ctx, { app: 'test calc', args: ['--new-window'] });
      expect(result.isOk()).toBe(true);
      expect(readFileSync(callLog, 'utf8')).toContain(
        `launch ${join(apps, 'org.test.Calc.desktop')} --arg=--new-window`,
      );
    });

    test.each([
      ['a bare command', 'bash', ['-c', 'id']],
      ['a path', '/bin/sh', []],
      ['a terminal', 'Test Term', []],
      ['an app that runs in a terminal', 'Test Top', []],
      ['an argument the app would act on', 'Test Calc', ['--exec=id']],
    ])('refuses %s without calling the CLI', async (_what, app, args) => {
      const result = await desktopLaunch(ctx, { app, args });
      expect(result._unsafeUnwrapErr().code).toBe('invalid-arguments');
      expect(readFileSync(callLog, 'utf8')).toBe('');
    });

    test('finds an app by the name in the language of the desktop', () => {
      const app = parseDesktopEntry(
        '/a/files.desktop',
        entry('Files', 'nautilus', 'Name[es]=Archivos\n[Desktop Action new]\nName[es]=Ventana\n'),
      );
      expect(app?.names).toEqual(['files.desktop', 'files', 'Files', 'Archivos']);
    });

    test('finds Flatpak apps without the variable a desktop session sets', () => {
      const saved = process.env.XDG_DATA_DIRS;
      const exported = join(dir, '.local/share/flatpak/exports/share/applications');
      mkdirSync(exported, { recursive: true });
      writeFileSync(join(exported, 'org.test.Flat.desktop'), entry('Test Flat', 'flatpak run x'));
      process.env.XDG_DATA_DIRS = '/usr/share';
      try {
        const found = installedApps('linux', dir).some((app) => app.names.includes('Test Flat'));
        expect(found).toBe(true);
      } finally {
        if (saved === undefined) delete process.env.XDG_DATA_DIRS;
        else process.env.XDG_DATA_DIRS = saved;
      }
    });

    test('an app that is a script is an app; a bare interpreter is not', () => {
      const runs = (exec: string) =>
        parseDesktopEntry('/a/x.desktop', entry('X', exec))?.runsCommands;
      expect(runs('python3 /usr/share/x/main.py')).toBe(false);
      expect(runs('env FOO=1 python3 %F')).toBe(true);
    });
  });

  test('reads the bundle id of a binary Info.plist', () => {
    // Written with Python's plistlib (FMT_BINARY).
    const plist = Buffer.from(
      'YnBsaXN0MDDTAQIDBAUGXxASQ0ZCdW5kbGVJZGVudGlmaWVyXENGQnVuZGxlTmFtZVFOXxAcY29tLmV4YW1wbGUuZWRpdG9yLmxvbmcubmFtZWMA3ABuAO8QAwgPJDEzUlkAAAAAAAABAQAAAAAAAAAHAAAAAAAAAAAAAAAAAAAAWw==',
      'base64',
    );
    expect(binaryPlistString(plist, 'CFBundleIdentifier')).toBe('com.example.editor.long.name');
    expect(binaryPlistString(plist, 'CFBundleName')).toBe('Ünï');
    expect(binaryPlistString(plist, 'N')).toBeNull();
    expect(binaryPlistString(plist.subarray(0, 60), 'CFBundleName')).toBeNull();
  });

  test('a ref not from the latest snapshot is stale, without calling the CLI', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    writeFileSync(callLog, '');
    const result = await desktopAct(ctx, { action: 'click', ref: '@older:e1' });
    expect(result._unsafeUnwrapErr().code).toBe('stale-ref');
    expect(readFileSync(callLog, 'utf8')).toBe('');
  });

  test.skipIf(cannotRunScriptFixture)('a CLI error becomes its stable code', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    const result = await desktopAct(ctx, { action: 'fill', ref: '@snapA:e2', value: '3' });
    expect(result._unsafeUnwrapErr().code).toBe('policy-denied');
  });

  test('lists the user’s threads that used the desktop, until each is released', async () => {
    expect(desktopThreadsOf('u1')).toEqual([]);
    await desktopSnapshot(ctx, { app: 'calc' });
    expect(desktopThreadsOf('u1')).toEqual([ctx.threadId]);
    // Another user's threads are never listed.
    expect(desktopThreadsOf('u2')).toEqual([]);
    releaseDesktopThread(ctx.threadId);
    expect(desktopThreadsOf('u1')).toEqual([]);
  });

  test.skipIf(cannotRunScriptFixture)('one thread at a time per user', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    const other = await desktopSnapshot({ userId: 'u1', threadId: 't2' }, { app: 'calc' });
    expect(other._unsafeUnwrapErr().code).toBe('desktop-busy');
    const otherUser = await desktopSnapshot({ userId: 'u2', threadId: 't3' }, { app: 'calc' });
    expect(otherUser.isOk()).toBe(true);
  });

  test.skipIf(cannotRunScriptFixture)(
    'captures a frame after an action unless the user turned captures off',
    async () => {
      const withFrames = { ...ctx, assetsDir: dir };
      await desktopSnapshot(withFrames, { app: 'calc' });
      writeFileSync(callLog, '');
      await desktopAct(withFrames, { action: 'click', ref: '@snapA:e1' });
      await waitForCall('screenshot');
      expect(readFileSync(callLog, 'utf8')).toContain(`screenshot ${dir}`);

      resetDesktopTools();
      const off = { ...withFrames, desktopFrames: false };
      await desktopSnapshot(off, { app: 'calc' });
      writeFileSync(callLog, '');
      await desktopAct(off, { action: 'click', ref: '@snapA:e1' });
      await new Promise((r) => setTimeout(r, 100));
      expect(readFileSync(callLog, 'utf8')).not.toContain('screenshot');
    },
  );

  test.skipIf(cannotRunScriptFixture)(
    'every call runs in the user’s session; an action shows its label first',
    async () => {
      await desktopSnapshot(ctx, { app: 'calc' });
      await desktopAct(ctx, { action: 'click', ref: '@snapA:e1' });
      const lines = readFileSync(callLog, 'utf8').trim().split('\n');
      expect(lines).toEqual([
        'session start --name funny-u1 --no-trace',
        'snapshot --compact --app calc -i --session sess1',
        'cursor-overlay enable --label click button "7" --session sess1',
        'click @snapA:e1 --session sess1',
      ]);
    },
  );

  test.skipIf(cannotRunScriptFixture)(
    'no cursor when the user turned it off; the session stays',
    async () => {
      const off = { ...ctx, desktopCursor: false };
      await desktopSnapshot(off, { app: 'calc' });
      await desktopAct(off, { action: 'click', ref: '@snapA:e1' });
      const log = readFileSync(callLog, 'utf8');
      expect(log).not.toContain('cursor-overlay');
      expect(log).toContain('click @snapA:e1 --session sess1');
    },
  );

  test('a headed action the user has not allowed is refused before the CLI runs', async () => {
    writeFileSync(callLog, '');
    const result = await desktopAct(ctx, {
      action: 'press',
      keys: 'return',
      app: 'calc',
      headed: true,
    });
    expect(result._unsafeUnwrapErr().code).toBe('policy-denied');
    expect(result._unsafeUnwrapErr().message).toContain('Let agents use my mouse and keyboard');
    expect(readFileSync(callLog, 'utf8')).toBe('');
  });

  test.skipIf(cannotRunScriptFixture)(
    'a headed action the user allowed runs with --headed, and the activity says so',
    async () => {
      const allowed = { ...ctx, desktopHeaded: true };
      await desktopSnapshot(allowed, { app: 'calc' });
      await desktopAct(allowed, { action: 'click', ref: '@snapA:e1', headed: true });
      expect(readFileSync(callLog, 'utf8')).toContain('click @snapA:e1 --session sess1 --headed');
      const last = emitToUser.mock.calls.at(-1)?.[1];
      expect(last.data.label).toBe('click button "7" (using your mouse)');
    },
  );

  test.skipIf(cannotRunScriptFixture)(
    'a headless action that answered ok says what to do if it changed nothing',
    async () => {
      await desktopSnapshot(ctx, { app: 'calc' });
      const off = await desktopAct(ctx, { action: 'click', ref: '@snapA:e1' });
      expect(JSON.stringify(off._unsafeUnwrap())).toContain('headed actions are off');
      const allowed = { ...ctx, desktopHeaded: true };
      const on = await desktopAct(allowed, { action: 'click', ref: '@snapA:e1' });
      expect(JSON.stringify(on._unsafeUnwrap())).toContain('retry it with headed: true');
      const headed = await desktopAct(allowed, { action: 'click', ref: '@snapA:e1', headed: true });
      expect(JSON.stringify(headed._unsafeUnwrap())).not.toContain('headed');
    },
  );

  test.skipIf(cannotRunScriptFixture)(
    'a refused headless action says whether headed may be tried',
    async () => {
      await desktopSnapshot(ctx, { app: 'calc' });
      const off = await desktopAct(ctx, { action: 'fill', ref: '@snapA:e2', value: '3' });
      expect(off._unsafeUnwrapErr().message).toContain('Headed actions are off');
      const allowed = { ...ctx, desktopHeaded: true };
      const on = await desktopAct(allowed, { action: 'fill', ref: '@snapA:e2', value: '3' });
      expect(on._unsafeUnwrapErr().message).toContain('retry this action with headed: true');
    },
  );

  test.skipIf(cannotRunScriptFixture)(
    'in a sandbox the hints name no user: it is not their mouse',
    async () => {
      const sandbox = { ...ctx, desktopHeaded: true, desktopSandbox: true };
      await desktopSnapshot(sandbox, { app: 'calc' });
      const done = await desktopAct(sandbox, { action: 'click', ref: '@snapA:e1' });
      const refused = await desktopAct(sandbox, { action: 'fill', ref: '@snapA:e2', value: '3' });
      const said = JSON.stringify(done._unsafeUnwrap()) + refused._unsafeUnwrapErr().message;
      expect(said).toContain('retry it with headed: true');
      expect(said).toContain('Retry this action with headed: true');
      expect(said).not.toContain('the user');
      await desktopAct(sandbox, { action: 'click', ref: '@snapA:e1', headed: true });
      expect(emitToUser.mock.calls.at(-1)?.[1].data.label).toBe('click button "7"');
    },
  );

  test('never forwards --headed or --force', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    await desktopAct(ctx, { action: 'press', keys: 'ctrl+q', app: '--force' });
    expect(readFileSync(callLog, 'utf8')).not.toContain('--force');
  });
});

describe('the agent-desktop installed with funny', () => {
  let dir: string;
  const native = `agent-desktop-${process.platform}-${process.arch}${
    process.platform === 'win32' ? '.exe' : ''
  }`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'desktop-pkg-'));
    mkdirSync(join(dir, 'bin'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("runs this platform's native binary, not the package's Node launcher", () => {
    writeFileSync(join(dir, 'bin', 'agent-desktop'), '#!/usr/bin/env node\n');
    writeFileSync(join(dir, 'bin', native), '', { mode: 0o755 });
    expect(bundledBinary(dir)).toBe(realpathSync(join(dir, 'bin', native)));
  });

  test('on Windows, runs a copy named agent-desktop.exe, refreshed when the binary changes', () => {
    // agent-desktop only starts its cursor overlay from an image with that name
    // (vercel-labs/agent-desktop#619).
    const source = join(dir, 'bin', 'agent-desktop-win32-x64.exe');
    writeFileSync(source, 'v1');
    const copies = join(dir, 'copies');
    const copy = overlayCapableBinary(source, copies, 'win32');
    expect(copy).toBe(join(copies, 'agent-desktop.exe'));
    expect(readFileSync(copy, 'utf8')).toBe('v1');

    writeFileSync(source, 'v2-upgraded');
    expect(readFileSync(overlayCapableBinary(source, copies, 'win32'), 'utf8')).toBe('v2-upgraded');
  });

  test('keeps a binary already named agent-desktop.exe, and every binary off Windows', () => {
    const named = join(dir, 'bin', 'agent-desktop.exe');
    writeFileSync(named, '');
    expect(overlayCapableBinary(named, join(dir, 'copies'), 'win32')).toBe(named);
    const linux = join(dir, 'bin', 'agent-desktop-linux-x64');
    writeFileSync(linux, '');
    expect(overlayCapableBinary(linux, join(dir, 'copies'), 'linux')).toBe(linux);
  });

  test('none when the package has no binary for this platform, or is not installed', () => {
    writeFileSync(join(dir, 'bin', 'agent-desktop'), '#!/usr/bin/env node\n');
    expect(bundledBinary(dir)).toBeNull();
    expect(bundledBinary(null)).toBeNull();
  });
});

describe('who gets funny_desktop', () => {
  const env = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'desktop-gate-'));
    const bin = join(dir, 'agent-desktop');
    writeFileSync(bin, '#!/bin/sh\nexit 0\n');
    chmodSync(bin, 0o755);
    process.env.FUNNY_AGENT_DESKTOP_BIN = bin;
    process.env.WAYLAND_DISPLAY = 'wayland-0';
    resetDesktopBinary();
    getProfile.mockReset();
    getProfile.mockResolvedValue({ desktopToolsEnabled: true });
  });

  afterEach(() => {
    process.env = { ...env };
    resetDesktopBinary();
    rmSync(dir, { recursive: true, force: true });
    stopAgentMcpHttp();
  });

  const thread = { id: 't1', userId: 'u1', source: 'web' } as never;

  test('in a sandbox with a desktop, every thread but a read-only one has it', () => {
    for (const source of ['web', 'automation', 'factory']) {
      expect(canUseDesktop({ runtime: 'sandbox', source }, true)).toBe(true);
      expect(canUseDesktop({ runtime: 'sandbox', source }, false)).toBe(false);
    }
    expect(canUseDesktop({ runtime: 'sandbox', readOnly: 1 }, true)).toBe(false);
    // The variant opens the sandbox's own desktop only, never the user's.
    expect(canUseDesktop({ source: 'factory' }, true)).toBe(false);
  });

  describe('in a sandbox', () => {
    const sandboxThread = (more: { readOnly?: number; toolPolicy?: string } = {}) =>
      ({ id: 't1', userId: 'u1', runtime: 'sandbox', source: 'factory', ...more }) as never;

    test('its desktop is on without asking the owner’s Preferences', async () => {
      process.env[SANDBOX_VARIANT_ENV] = 'desktop';
      getProfile.mockResolvedValue({ desktopToolsEnabled: false });
      const servers = await withDesktopMcpServer('t1', sandboxThread(), {});
      expect(Object.keys(servers ?? {})).toEqual(['funny_desktop']);
      expect(getProfile).not.toHaveBeenCalled();
    });

    test('a read-only or orchestrator thread gets none', async () => {
      process.env[SANDBOX_VARIANT_ENV] = 'desktop';
      const orchestrator = {
        toolPolicy: JSON.stringify({ id: 'orchestrator', allowedTools: [], disallowedTools: [] }),
      };
      expect(await withDesktopMcpServer('t1', sandboxThread({ readOnly: 1 }), {})).toEqual({});
      expect(await withDesktopMcpServer('t1', sandboxThread(orchestrator), {})).toEqual({});
    });

    test('another variant gets none, whatever the owner’s Preferences say', async () => {
      for (const variant of ['base', 'android']) {
        process.env[SANDBOX_VARIANT_ENV] = variant;
        expect(await withDesktopMcpServer('t1', sandboxThread(), {})).toEqual({});
      }
    });
  });

  test('canUseDesktop refuses read-only, sandbox, automation and factory threads', () => {
    expect(canUseDesktop({ source: 'web' })).toBe(true);
    expect(canUseDesktop({ readOnly: 1 })).toBe(false);
    expect(canUseDesktop({ runtime: 'sandbox' })).toBe(false);
    expect(canUseDesktop({ source: 'automation' })).toBe(false);
    expect(canUseDesktop({ source: 'factory' })).toBe(false);
    expect(canUseDesktop(undefined)).toBe(false);
  });

  test('on when the owner turned it on and the runner can offer it', async () => {
    const servers = await withDesktopMcpServer('t1', thread, {});
    expect(Object.keys(servers ?? {})).toEqual(['funny_desktop']);
    expect(getProfile).toHaveBeenCalledWith('u1');
  });

  test('off while the owner has not turned it on', async () => {
    getProfile.mockResolvedValue({ desktopToolsEnabled: false });
    expect(await withDesktopMcpServer('t1', thread, {})).toEqual({});
    getProfile.mockResolvedValue(null);
    expect(await withDesktopMcpServer('t1', thread, {})).toEqual({});
  });

  test('off, and the agent still starts, when the preferences cannot be read', async () => {
    getProfile.mockRejectedValue(new Error('the server did not answer'));
    const servers = {};
    // The servers it was given come back untouched: the start goes on without funny_desktop.
    expect(await withDesktopMcpServer('t1', thread, servers)).toBe(servers);
  });

  test('off when agent-desktop is not installed', async () => {
    process.env.FUNNY_AGENT_DESKTOP_BIN = join(dir, 'missing');
    resetDesktopBinary();
    expect(await withDesktopMcpServer('t1', thread, {})).toEqual({});
  });

  test('off on Linux without a graphical session', async () => {
    if (process.platform !== 'linux') return;
    delete process.env.WAYLAND_DISPLAY;
    delete process.env.DISPLAY;
    expect(await withDesktopMcpServer('t1', thread, {})).toEqual({});
  });

  test('off for a thread canUseDesktop refuses, without reading the profile', async () => {
    const factory = { id: 't2', userId: 'u1', source: 'factory' } as never;
    expect(await withDesktopMcpServer('t2', factory, {})).toEqual({});
    expect(getProfile).not.toHaveBeenCalled();
  });
});
