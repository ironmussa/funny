import { describe, expect, mock, test, vi } from 'bun:test';

import { okAsync } from 'neverthrow';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { applyCdpPageAudio } from '../../services/browser-automation/page-audio.js';

function fakeClient(mutesTabs: boolean) {
  return {
    addInitScript: vi.fn(async () => 'script-1'),
    removeInitScript: vi.fn(async () => {}),
    execute: vi.fn(async () => undefined),
    setFrameScript: vi.fn(() => okAsync<void, Error>(undefined)),
    setTabMuted: vi.fn(async () => mutesTabs),
  };
}

describe('applyCdpPageAudio', () => {
  test('a tab of the desktop app is muted by Electron, with no script in the page', async () => {
    const client = fakeClient(true);
    await applyCdpPageAudio(client, true, 'embedded');
    expect(client.setTabMuted).toHaveBeenCalledWith(true);
    expect(client.addInitScript).not.toHaveBeenCalled();
  });

  test('an older desktop app gets the page script, and its frames are left alone', async () => {
    const client = fakeClient(false);
    await applyCdpPageAudio(client, true, 'embedded');
    expect(client.addInitScript).toHaveBeenCalledTimes(1);
    expect(client.setFrameScript).not.toHaveBeenCalled();
  });

  test('headless Chrome gets the script in the page and in its cross-origin frames', async () => {
    const client = fakeClient(false);
    await applyCdpPageAudio(client, true, 'headless');
    expect(client.setTabMuted).not.toHaveBeenCalled();
    expect(client.addInitScript).toHaveBeenCalledTimes(1);
    expect(client.setFrameScript).toHaveBeenCalledTimes(1);
  });
});
