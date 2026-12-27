import { describe, expect, test } from 'bun:test';

import { FrameScripts, type FrameCdpClient } from '../chrome/frame-scripts.js';

interface SentParams {
  identifier?: string;
  expression?: string;
}

function fakeClient() {
  const sent: Array<{ method: string; params?: SentParams; sessionId?: string }> = [];
  const listeners = new Map<string, (params: { sessionId: string }) => void>();
  let scripts = 0;
  return {
    sent,
    emit: (event: string, sessionId: string) => listeners.get(event)?.({ sessionId }),
    methods: (sessionId: string) =>
      sent.flatMap((c) => (c.sessionId === sessionId ? [c.method] : [])),
    // SAFETY: `FrameScripts` only sends these commands and listens to these events.
    client: {
      async send(method: string, params?: SentParams, sessionId?: string) {
        sent.push({ method, params, sessionId });
        return method === 'Page.addScriptToEvaluateOnNewDocument'
          ? { identifier: `script-${++scripts}` }
          : {};
      },
      on: (event: string, listener: (params: { sessionId: string }) => void) =>
        listeners.set(event, listener),
    } as FrameCdpClient,
  };
}

describe('FrameScripts', () => {
  test('a new frame gets the script before it is let go, and its own frames are followed', async () => {
    const fake = fakeClient();
    await new FrameScripts(fake.client).set('one');
    fake.emit('Target.attachedToTarget', 'frame-1');
    expect(fake.methods('frame-1')).toEqual([
      'Page.addScriptToEvaluateOnNewDocument',
      'Page.enable',
      'Runtime.evaluate',
      'Target.setAutoAttach',
      'Runtime.runIfWaitingForDebugger',
    ]);
  });

  test('a new script replaces the old one in the frames still there', async () => {
    const fake = fakeClient();
    const scripts = new FrameScripts(fake.client);
    await scripts.set('one');
    fake.emit('Target.attachedToTarget', 'frame-1');
    fake.emit('Target.attachedToTarget', 'frame-2');
    await Bun.sleep(0);
    fake.emit('Target.detachedFromTarget', 'frame-2');
    fake.sent.length = 0;

    await scripts.set('two');
    expect(fake.sent).toContainEqual({
      method: 'Page.removeScriptToEvaluateOnNewDocument',
      params: { identifier: 'script-1' },
      sessionId: 'frame-1',
    });
    expect(fake.sent).toContainEqual({
      method: 'Runtime.evaluate',
      params: { expression: 'two' },
      sessionId: 'frame-1',
    });
    expect(fake.methods('frame-2')).toEqual([]);
  });
});
