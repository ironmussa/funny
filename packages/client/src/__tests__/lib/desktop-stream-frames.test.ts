/**
 * Two desktops can stream to one user: their own and a sandbox's. A frame is
 * drawn only while the panel shows the desktop it is of.
 */
import { afterEach, beforeEach, expect, test, vi } from 'bun:test';

import { waitFor } from '@testing-library/react';

import { pushDesktopStreamFrame } from '@/lib/realtime/desktop-stream-frames';
import { useDesktopPanelStore } from '@/stores/desktop-panel-store';

const realFetch = globalThis.fetch;
let answer: () => void = () => {};
const revoked = vi.fn();

const jpeg = (seq: number, threadId?: string) =>
  pushDesktopStreamFrame({
    seq,
    width: 960,
    height: 600,
    at: seq,
    codec: 'jpeg',
    url: `/api/browser-v1/resources/r${seq}`,
    threadId,
  });
const shown = () => useDesktopPanelStore.getState().stream.frame?.seq;

beforeEach(() => {
  revoked.mockClear();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${Math.random()}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoked);
  globalThis.fetch = vi.fn(
    () => new Promise<Response>((resolve) => (answer = () => resolve(new Response('jpeg')))),
  ) as never;
  useDesktopPanelStore.getState().showDesktop(null);
  useDesktopPanelStore.getState().applyStreamState('stopped');
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

test('a frame of a desktop that is not shown is not even fetched', () => {
  jpeg(1, 't1');
  useDesktopPanelStore.getState().showDesktop('t1');
  jpeg(2);
  jpeg(3, 't2');
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

test('a frame that arrives after the panel moved to another desktop is dropped', async () => {
  jpeg(4);
  useDesktopPanelStore.getState().showDesktop('t1');
  answer();
  await waitFor(() => expect(revoked).toHaveBeenCalledTimes(1));
  expect(shown()).toBeUndefined();

  jpeg(5, 't1');
  answer();
  await waitFor(() => expect(shown()).toBe(5));
});
