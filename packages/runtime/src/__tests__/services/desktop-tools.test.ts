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
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const emitToUser = vi.fn();
mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/service-registry.js', () => ({ getServices: vi.fn() }));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser } }));

import { stopAgentMcpHttp } from '../../services/agent-mcp-http.js';
import { withDesktopMcpServer } from '../../services/agent-startup/agent-profile.js';
import {
  envelopeError,
  parseEnvelope,
  resetDesktopBinary,
} from '../../services/desktop-automation/desktop-cli.js';
import {
  desktopAct,
  desktopSnapshot,
  resetDesktopTools,
} from '../../services/desktop-automation/desktop-tools.js';
import { renderTree, snapshotIdOf } from '../../services/desktop-automation/desktop-tree.js';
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
  set-value) echo '{"ok":false,"error":{"code":"POLICY_DENIED","message":"no"}}'; exit 1 ;;
  *) echo '{"ok":true,"data":{}}' ;;
esac
`,
    );
    chmodSync(bin, 0o755);
    process.env.FUNNY_AGENT_DESKTOP_BIN = bin;
    process.env.FUNNY_DESKTOP_FRAMES = '0';
    resetDesktopBinary();
  });

  afterAll(() => {
    delete process.env.FUNNY_AGENT_DESKTOP_BIN;
    delete process.env.FUNNY_DESKTOP_FRAMES;
    resetDesktopBinary();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetDesktopTools();
    emitToUser.mockClear();
    writeFileSync(callLog, '');
  });

  const ctx = { userId: 'u1', threadId: 't1' };

  test('snapshot then click a ref from it; the panel hears both', async () => {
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
  });

  test('a ref not from the latest snapshot is stale, without calling the CLI', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    writeFileSync(callLog, '');
    const result = await desktopAct(ctx, { action: 'click', ref: '@older:e1' });
    expect(result._unsafeUnwrapErr().code).toBe('stale-ref');
    expect(readFileSync(callLog, 'utf8')).toBe('');
  });

  test('a CLI error becomes its stable code', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    const result = await desktopAct(ctx, { action: 'fill', ref: '@snapA:e2', value: '3' });
    expect(result._unsafeUnwrapErr().code).toBe('policy-denied');
  });

  test('one thread at a time per user', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    const other = await desktopSnapshot({ userId: 'u1', threadId: 't2' }, { app: 'calc' });
    expect(other._unsafeUnwrapErr().code).toBe('desktop-busy');
    const otherUser = await desktopSnapshot({ userId: 'u2', threadId: 't3' }, { app: 'calc' });
    expect(otherUser.isOk()).toBe(true);
  });

  test('never forwards --headed or --force', async () => {
    await desktopSnapshot(ctx, { app: 'calc' });
    await desktopAct(ctx, { action: 'press', keys: 'ctrl+q', app: '--force' });
    expect(readFileSync(callLog, 'utf8')).not.toContain('--force');
  });
});

describe('who gets funny_desktop', () => {
  afterEach(() => {
    delete process.env.FUNNY_DESKTOP_TOOLS;
    stopAgentMcpHttp();
  });

  test('canUseDesktop refuses read-only, sandbox, automation and factory threads', () => {
    expect(canUseDesktop({ source: 'web' })).toBe(true);
    expect(canUseDesktop({ readOnly: 1 })).toBe(false);
    expect(canUseDesktop({ runtime: 'sandbox' })).toBe(false);
    expect(canUseDesktop({ source: 'automation' })).toBe(false);
    expect(canUseDesktop({ source: 'factory' })).toBe(false);
    expect(canUseDesktop(undefined)).toBe(false);
  });

  test('off unless FUNNY_DESKTOP_TOOLS=1', async () => {
    const thread = { id: 't1', userId: 'u1', source: 'web' } as never;
    expect(await withDesktopMcpServer('t1', thread, {})).toEqual({});
    process.env.FUNNY_DESKTOP_TOOLS = '1';
    const servers = await withDesktopMcpServer('t1', thread, {});
    expect(Object.keys(servers ?? {})).toEqual(['funny_desktop']);
  });
});
