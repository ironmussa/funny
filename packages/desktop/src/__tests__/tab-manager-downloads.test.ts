/**
 * Regression: the relay could not cancel a download of an embedded tab (the
 * item was not kept), so the runner's byte limit did not stop it.
 */
import { describe, expect, mock, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { asProfileKey } from '../relay/types.js';

class FakeSession extends EventEmitter {
  setUserAgent() {}
  setPermissionRequestHandler() {}
  setPermissionCheckHandler() {}
}

class FakeDownloadItem extends EventEmitter {
  getURL = () => 'https://x.test/big.iso';
  getFilename = () => 'big.iso';
  getReceivedBytes = () => 10;
  getTotalBytes = () => 100;
  cancel() {
    this.emit('done', {}, 'cancelled');
  }
}

const sessions: FakeSession[] = [];
mock.module('electron', () => ({
  session: {
    fromPartition: () => {
      const created = new FakeSession();
      sessions.push(created);
      return created;
    },
  },
  WebContentsView: () => {},
}));

const { EmbeddedTabManager } = await import('../embedded-browser/tab-manager.js');

function key(name: string) {
  const profile = asProfileKey(name);
  if (!profile) throw new Error('bad profile key');
  return profile;
}

describe('a download of an embedded tab', () => {
  test('is canceled by its guid, only for its own profile and only while it runs', () => {
    const events: Array<{ guid: unknown; state: unknown }> = [];
    const manager = new EmbeddedTabManager({
      window: { on: () => {} } as never,
      onDownloadEvent: (_profile, _method, params) =>
        events.push({ guid: params.guid, state: params.state }),
    });
    manager.getSessionForContext(undefined, key('alice'));
    sessions[0]!.emit('will-download', {}, new FakeDownloadItem(), undefined);
    const guid = String(events[0]?.guid);

    expect(manager.cancelDownload(guid, key('bob'))).toBe(false);
    expect(manager.cancelDownload(guid, key('alice'))).toBe(true);
    expect(events.at(-1)).toEqual({ guid, state: 'canceled' });
    expect(manager.cancelDownload(guid, key('alice'))).toBe(false);
  });
});
