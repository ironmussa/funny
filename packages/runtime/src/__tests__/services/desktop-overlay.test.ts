/**
 * funny_desktop's cursor overlay: one agent-desktop session per user, the
 * label shown before an action, hidden after a quiet spell, off for good where
 * agent-desktop cannot draw it, and the sessions ended on shutdown. Runs
 * against a fake CLI runner, so it runs on every platform.
 */

import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import type { DesktopToolError } from '../../services/desktop-automation/desktop-cli.js';
import {
  createDesktopOverlays,
  type OverlayCli,
} from '../../services/desktop-automation/desktop-overlay.js';

interface Call {
  args: string[];
  session?: string | null;
}

function fakeCli(answers: { rendered?: boolean; overlayError?: DesktopToolError } = {}) {
  const calls: Call[] = [];
  let sessions = 0;
  const cli = ((args: string[], schema, options) => {
    calls.push({ args, session: options?.session });
    let data: unknown = {};
    if (args[0] === 'session' && args[1] === 'start') data = { session_id: `s${++sessions}` };
    if (args[0] === 'cursor-overlay' && args[1] === 'enable') {
      if (answers.overlayError) return errAsync(answers.overlayError);
      data = { rendered: answers.rendered ?? true };
    }
    const parsed = schema.safeParse(data);
    return parsed.success
      ? okAsync(parsed.data)
      : errAsync({ code: 'action-failed', message: 'shape' } as DesktopToolError);
  }) as OverlayCli;
  return { cli, calls };
}

const line = (c: Call) => `${c.args.join(' ')}${c.session ? ` @${c.session}` : ''}`;

describe('desktop overlays', () => {
  let fake: ReturnType<typeof fakeCli>;

  beforeEach(() => {
    fake = fakeCli();
  });

  test('one session per user, started once, shared by every call', async () => {
    const overlays = createDesktopOverlays(fake.cli);
    expect((await overlays.sessionOf('u1'))._unsafeUnwrap()).toBe('s1');
    expect((await overlays.sessionOf('u1'))._unsafeUnwrap()).toBe('s1');
    expect((await overlays.sessionOf('u2'))._unsafeUnwrap()).toBe('s2');
    expect(fake.calls.filter((c) => c.args[0] === 'session')).toHaveLength(2);
    overlays.reset();
  });

  test('shows the label in the user’s session before the action', async () => {
    const overlays = createDesktopOverlays(fake.cli);
    await overlays.showIntent('u1', 'click button "7"');
    expect(fake.calls.map(line)).toEqual([
      'session start --name funny-u1 --no-trace',
      'cursor-overlay enable --label click button "7" @s1',
    ]);
    overlays.reset();
  });

  test('hides the cursor after a quiet spell, keeping the session', async () => {
    const overlays = createDesktopOverlays(fake.cli, 20);
    await overlays.showIntent('u1', 'opened calc');
    await new Promise((r) => setTimeout(r, 60));
    expect(fake.calls.map(line)).toContain('cursor-overlay disable @s1');
    // The next action shows it again in the same session.
    await overlays.showIntent('u1', 'pressed return');
    expect(fake.calls.filter((c) => c.args[0] === 'session')).toHaveLength(1);
    expect(line(fake.calls.at(-1)!)).toBe('cursor-overlay enable --label pressed return @s1');
    overlays.reset();
  });

  test('hiding a cursor that is not shown calls nothing', async () => {
    const overlays = createDesktopOverlays(fake.cli);
    await overlays.sessionOf('u1');
    await overlays.hide('u1');
    expect(fake.calls.map((c) => c.args[0])).toEqual(['session']);
    overlays.reset();
  });

  test('where it is not rendered, the overlay stays off for that user', async () => {
    fake = fakeCli({ rendered: false });
    const overlays = createDesktopOverlays(fake.cli);
    await overlays.showIntent('u1', 'click a');
    await overlays.showIntent('u1', 'click b');
    expect(fake.calls.filter((c) => c.args[0] === 'cursor-overlay')).toHaveLength(1);
    overlays.reset();
  });

  test('an overlay error never fails the caller, and is not retried', async () => {
    fake = fakeCli({
      overlayError: { code: 'unsupported', message: 'PLATFORM_NOT_SUPPORTED: no' },
    });
    const overlays = createDesktopOverlays(fake.cli);
    expect((await overlays.showIntent('u1', 'click a')).isOk()).toBe(true);
    await overlays.showIntent('u1', 'click b');
    expect(fake.calls.filter((c) => c.args[0] === 'cursor-overlay')).toHaveLength(1);
    overlays.reset();
  });

  test('without a session, nothing is drawn and the tools run in the default namespace', async () => {
    const calls: Call[] = [];
    const failing = ((args: string[], _schema, options) => {
      calls.push({ args, session: options?.session });
      return errAsync({ code: 'action-failed', message: 'no sessions here' });
    }) as OverlayCli;
    const overlays = createDesktopOverlays(failing);
    expect((await overlays.sessionOf('u1'))._unsafeUnwrap()).toBeNull();
    await overlays.showIntent('u1', 'click a');
    expect(calls.map((c) => c.args[0])).toEqual(['session']);
    overlays.reset();
  });

  test('shutdown ends every user’s session', async () => {
    const overlays = createDesktopOverlays(fake.cli);
    await overlays.showIntent('u1', 'click a');
    await overlays.sessionOf('u2');
    await overlays.endAll();
    const ends = fake.calls.filter((c) => c.args.join(' ') === 'session end');
    expect(ends.map((c) => c.session).sort()).toEqual(['s1', 's2']);
  });
});
