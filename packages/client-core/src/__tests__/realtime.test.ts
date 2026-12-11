import { describe, expect, test } from 'bun:test';

import {
  createRealtimeController,
  createRealtimeDispatcher,
  type RealtimeActionPorts,
  type RealtimeEffect,
  type RealtimeEvent,
} from '../realtime';
import { createInMemoryPlatform } from '../testing/in-memory-platform';

describe('realtime core', () => {
  test('routes typed events through narrow ports and emits semantic effects', () => {
    const actions: Array<{ port: keyof RealtimeActionPorts; event: RealtimeEvent }> = [];
    const effects: RealtimeEffect[] = [];
    const port = (name: keyof RealtimeActionPorts) => (event: RealtimeEvent) =>
      actions.push({ port: name, event });
    const dispatcher = createRealtimeDispatcher({
      actions: {
        agent: port('agent'),
        terminal: port('terminal'),
        thread: port('thread'),
        git: port('git'),
        automation: port('automation'),
        pipeline: port('pipeline'),
        workflow: port('workflow'),
        presence: port('presence'),
        testing: port('testing'),
        browserSession: port('browserSession'),
        infrastructure: port('infrastructure'),
      },
      effects: { emit: (effect) => effects.push(effect) },
    });

    dispatcher.dispatch({
      type: 'agent:result',
      threadId: 't1',
      data: { status: 'failed', errorReason: 'timeout' },
    });
    dispatcher.dispatch({
      type: 'pty:error',
      threadId: 't1',
      data: { ptyId: 'pty-1', error: 'shell failed' },
    });
    dispatcher.dispatch({
      type: 'worktree:setup',
      threadId: 't1',
      data: { step: 'clone' },
    });
    dispatcher.dispatch({
      type: 'git:workflow_progress',
      threadId: 't1',
      data: {
        status: 'step_update',
        steps: [{ id: 'hooks', status: 'failed', error: 'lint failed' }],
      },
    });

    expect(actions.map((value) => value.port)).toEqual([
      'agent',
      'terminal',
      'infrastructure',
      'git',
    ]);
    expect(effects).toEqual([
      { type: 'agent-result', threadId: 't1', status: 'failed', errorReason: 'timeout' },
      { type: 'terminal-error', ptyId: 'pty-1', message: 'shell failed' },
      {
        type: 'application-event',
        name: 'worktree:setup',
        detail: { threadId: 't1', step: 'clone' },
      },
      { type: 'hook-failed', message: 'lint failed' },
    ]);
  });

  test('does not announce a result whose run continues on its own', () => {
    const effects: RealtimeEffect[] = [];
    const ignore = () => {};
    const dispatcher = createRealtimeDispatcher({
      actions: {
        agent: ignore,
        terminal: ignore,
        thread: ignore,
        git: ignore,
        automation: ignore,
        pipeline: ignore,
        workflow: ignore,
        presence: ignore,
        testing: ignore,
        browserSession: ignore,
        infrastructure: ignore,
      },
      effects: { emit: (effect) => effects.push(effect) },
    });

    // The turn ended while a command of the thread still runs: the thread
    // stays `running` (openspec `thread-running-while-command-holds`).
    dispatcher.dispatch({
      type: 'agent:result',
      threadId: 't1',
      data: { status: 'running', held: true },
    });
    expect(effects).toEqual([]);

    // The same from a runner before that change, or with a queued follow-up next.
    dispatcher.dispatch({
      type: 'agent:result',
      threadId: 't1',
      data: { status: 'completed', continuesAutomatically: true },
    });
    expect(effects).toEqual([]);

    dispatcher.dispatch({ type: 'agent:result', threadId: 't1', data: { status: 'completed' } });
    expect(effects).toEqual([
      { type: 'agent-result', threadId: 't1', status: 'completed', errorReason: undefined },
    ]);
  });

  test('gates reconnect and focus resync using lifecycle, route, connection, and throttle', () => {
    const host = createInMemoryPlatform({
      location: { pathname: '/projects/p1/threads/t1' },
      lifecycle: { focused: false, visible: false },
    });
    let connected = true;
    let now = 10_000;
    const focus: string[] = [];
    let reconnects = 0;
    const skipped: string[] = [];
    const controller = createRealtimeController({
      lifecycle: host.platform.lifecycle,
      navigation: host.platform.navigation,
      connected: () => connected,
      routeEligible: (pathname) => pathname.startsWith('/projects/'),
      clock: () => now,
      actions: {
        refreshForFocus: (reason) => focus.push(reason),
        refreshForReconnect: () => reconnects++,
        skipped: (_reason, cause) => skipped.push(cause),
      },
    });
    const stop = controller.start();
    expect(controller.handleConnected()).toBe(false);
    expect(controller.handleConnected()).toBe(true);
    expect(reconnects).toBe(1);

    host.controls.setLifecycle({ visible: true });
    expect(focus).toEqual(['visibility']);
    now += 100;
    host.controls.setLifecycle({ focused: true });
    expect(skipped).toContain('throttled');
    now += 3_000;
    connected = false;
    controller.considerFocusResync('focus');
    expect(skipped).toContain('disconnected');
    stop();
  });
});
