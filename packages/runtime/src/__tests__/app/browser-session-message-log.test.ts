import { afterEach, describe, expect, spyOn, test } from 'bun:test';

import { handleBrowserSessionMessage } from '../../app/browser-session-message-handler.js';
import { log } from '../../lib/logger.js';

const info = spyOn(log, 'info');
afterEach(() => info.mockClear());

const send = (type: string) =>
  handleBrowserSessionMessage(type, { sessionId: 'none', requestId: 'r1', x: 1, y: 1 }, 'user-1');

describe('the log of the browser panel commands', () => {
  // Regression: a line per mouse move was a quarter of the runner's log.
  test('commands sent on every mouse move or on a timer are not logged', () => {
    expect(send('browser-session:heartbeat')).toBe(true);
    expect(send('browser-session:input')).toBe(true);
    expect(send('browser-session:inspect-at')).toBe(true);
    expect(info).not.toHaveBeenCalled();
  });

  test('a command the user asked for is logged', () => {
    expect(send('browser-session:close')).toBe(true);
    expect(info).toHaveBeenCalledWith(
      'WS message received',
      expect.objectContaining({ type: 'browser-session:close' }),
    );
  });
});
