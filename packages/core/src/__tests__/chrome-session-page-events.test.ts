/**
 * `ChromeSession` reports main-frame navigation and JavaScript dialogs, so a
 * host without Playwright (openspec `agent-browser-engine`) can follow the
 * page, and answers a dialog over CDP.
 */

import { describe, expect, test, vi, mock } from 'bun:test';

const mocks = (() => {
  const handlers = new Map<string, (params: unknown) => void>();
  const calls: Array<{ method: string; params: unknown }> = [];
  const domain = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method: string) =>
          vi.fn((arg?: unknown) => {
            if (typeof arg === 'function') {
              handlers.set(`${name}.${method}`, arg as (params: unknown) => void);
              return undefined;
            }
            calls.push({ method: `${name}.${method}`, params: arg });
            return Promise.resolve({ frameTree: { resources: [] } });
          }),
      },
    );
  const client = new Proxy(
    { on: vi.fn() },
    { get: (target, key: string) => (key === 'on' ? target.on : domain(key)) },
  );
  const CDP = Object.assign(
    vi.fn(() => Promise.resolve(client)),
    { List: vi.fn(() => Promise.resolve([])) },
  );
  return { CDP, handlers, calls };
})();

mock.module('chrome-remote-interface', () => ({ default: mocks.CDP }));

import { ChromeSession } from '../chrome/chrome-session.js';

async function connected(): Promise<ChromeSession> {
  const session = new ChromeSession({ targetUrl: 'ws://127.0.0.1:1/devtools/page/T' });
  await session.connect();
  return session;
}

describe('ChromeSession page events', () => {
  test('reports navigation of the main frame only', async () => {
    const session = await connected();
    const urls: string[] = [];
    session.on('mainFrameNavigated', (url: string) => urls.push(url));
    const fire = mocks.handlers.get('Page.frameNavigated')!;
    fire({ frame: { id: 'main', url: 'https://a.test/' } });
    fire({ frame: { id: 'child', parentId: 'main', url: 'https://ads.test/' } });
    expect(urls).toEqual(['https://a.test/']);
  });

  test('reports an open dialog and its close', async () => {
    const session = await connected();
    const events: unknown[] = [];
    session.on('dialog', (d: unknown) => events.push(d));
    session.on('dialogClosed', () => events.push('closed'));
    mocks.handlers.get('Page.javascriptDialogOpening')!({ type: 'confirm', message: 'sure?' });
    mocks.handlers.get('Page.javascriptDialogClosed')!({ result: true });
    expect(events).toEqual([{ type: 'confirm', message: 'sure?', defaultPrompt: '' }, 'closed']);
  });

  test('answers a dialog', async () => {
    const session = await connected();
    mocks.calls.length = 0;
    await session.handleDialog(true, 'my name');
    expect(mocks.calls).toEqual([
      { method: 'Page.handleJavaScriptDialog', params: { accept: true, promptText: 'my name' } },
    ]);
  });

  test('adds and removes an init script', async () => {
    const session = await connected();
    mocks.calls.length = 0;
    await session.addInitScript('window.x = 1');
    await session.removeInitScript('id-1');
    expect(mocks.calls).toEqual([
      { method: 'Page.addScriptToEvaluateOnNewDocument', params: { source: 'window.x = 1' } },
      { method: 'Page.removeScriptToEvaluateOnNewDocument', params: { identifier: 'id-1' } },
    ]);
  });
});
