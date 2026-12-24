/**
 * A recording holds nothing the user does while they hold the page. The
 * screencast listener already skips those frames; the two frames the recording
 * tools capture themselves (the first and the last) must skip them too.
 */

import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const addFrame = vi.fn();

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: vi.fn() } }));
mock.module('../../services/browser-automation/recorder.js', () => ({
  hasFfmpeg: async () => true,
  ViewportRecorder: {
    start: async () => ({
      addFrame,
      stop: (path: string) => okAsync({ path, frames: 1, seconds: 1 }),
    }),
  },
}));

import { okAsync } from 'neverthrow';

import {
  browserRecordingStart,
  browserRecordingStop,
} from '../../services/browser-automation/browser-tools.js';
import { browserSessionManager } from '../../services/browser-session-manager.js';
import { buildBrowserSession, stubChromeSession } from '../helpers/builders-agents.js';

const ctx = { userId: 'u1', threadId: 't1', assetsDir: '/tmp' };
const sessionId = 'thread:t1';
const screenshot = vi.fn(async () => 'jpeg');

function userInput(kind: 'takeControl' | 'releaseControl') {
  return browserSessionManager.dispatchInput(ctx.userId, sessionId, { sessionId, kind });
}

/** The user clicks the page while its picture is being taken. */
function userTakesPageDuringCapture() {
  screenshot.mockImplementationOnce(async () => {
    await userInput('takeControl');
    return 'jpeg';
  });
}

beforeEach(() => {
  addFrame.mockClear();
  screenshot.mockClear();
  browserSessionManager['sessions'].set(
    sessionId,
    buildBrowserSession({
      sessionId,
      userId: ctx.userId,
      threadId: ctx.threadId,
      owner: 'thread',
      chromeSession: stubChromeSession({
        screenshot,
        setScreencast: vi.fn(() => okAsync(undefined)),
        disconnect: vi.fn(async () => {}),
      }),
    }),
  );
});

afterEach(() => {
  browserSessionManager['sessions'].clear();
});

describe('the frames the recording tools capture', () => {
  test('are recorded at the start and the end while the agent has the page', async () => {
    expect((await browserRecordingStart(ctx)).isOk()).toBe(true);
    expect(addFrame).toHaveBeenCalledTimes(1);
    expect((await browserRecordingStop(ctx)).isOk()).toBe(true);
    expect(addFrame).toHaveBeenCalledTimes(2);
  });

  test('starting while the user holds the page records nothing', async () => {
    await userInput('takeControl');
    expect((await browserRecordingStart(ctx)).isOk()).toBe(true);
    expect(addFrame).not.toHaveBeenCalled();
  });

  test('starting records nothing when the user takes the page during the capture', async () => {
    userTakesPageDuringCapture();
    expect((await browserRecordingStart(ctx)).isOk()).toBe(true);
    expect(screenshot).toHaveBeenCalledTimes(1);
    expect(addFrame).not.toHaveBeenCalled();
  });

  test('stopping while the user holds the page adds no last frame', async () => {
    await browserRecordingStart(ctx);
    addFrame.mockClear();
    await userInput('takeControl');
    expect((await browserRecordingStop(ctx)).isOk()).toBe(true);
    expect(addFrame).not.toHaveBeenCalled();
  });

  test('stopping adds no last frame when the user takes the page during the capture', async () => {
    await browserRecordingStart(ctx);
    addFrame.mockClear();
    screenshot.mockClear();
    userTakesPageDuringCapture();
    expect((await browserRecordingStop(ctx)).isOk()).toBe(true);
    expect(screenshot).toHaveBeenCalledTimes(1);
    expect(addFrame).not.toHaveBeenCalled();
  });
});
