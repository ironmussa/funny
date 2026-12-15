import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
/**
 * The picker's allowed folders outside $HOME (`/api/browse/allowed-roots`):
 * adding one opens it to `/list`, refused folders say why, and folders set in
 * FUNNY_BROWSE_ROOTS cannot be removed from the UI.
 */
import { mkdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { resolve } from 'path';

import browseApp from '../../routes/browse.js';
import { setBrowseRootsFileForTests } from '../../services/browse-roots-store.js';

const OUTSIDE = resolve(tmpdir(), `funny-allowed-roots-${Date.now()}`);
const posix = process.platform !== 'win32';

beforeAll(() => {
  mkdirSync(resolve(OUTSIDE, 'Downloads'), { recursive: true });
});

afterAll(() => {
  rmSync(OUTSIDE, { recursive: true, force: true });
});

beforeEach(() => {
  setBrowseRootsFileForTests(resolve(OUTSIDE, `roots-${Math.random()}.json`));
  delete process.env.FUNNY_BROWSE_ROOTS;
});

function post(path: unknown) {
  return browseApp.request('/allowed-roots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

const list = (path: string) => browseApp.request(`/list?path=${encodeURIComponent(path)}`);

describe.skipIf(!posix)('/allowed-roots', () => {
  test('a folder outside $HOME is refused until it is allowed', async () => {
    const downloads = resolve(OUTSIDE, 'Downloads');
    const refused = await list(downloads);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe('outside-home');

    const added = await post(downloads);
    expect(added.status).toBe(200);
    expect((await added.json()).roots).toEqual([{ path: downloads, source: 'saved' }]);

    expect((await list(downloads)).status).toBe(200);
  });

  test('GET lists them and DELETE removes a saved one', async () => {
    await post(OUTSIDE);
    const listed = await (await browseApp.request('/allowed-roots')).json();
    expect(listed.roots).toEqual([{ path: OUTSIDE, source: 'saved' }]);

    const removed = await browseApp.request(`/allowed-roots?path=${encodeURIComponent(OUTSIDE)}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect((await removed.json()).roots).toEqual([]);
    expect((await list(OUTSIDE)).status).toBe(403);
  });

  test('refuses / and system folders with a reason code', async () => {
    const root = await post('/');
    expect(root.status).toBe(400);
    expect((await root.json()).code).toBe('root-too-broad');
    expect((await (await post('/etc')).json()).code).toBe('root-blocked');
    expect((await post('')).status).toBe(400);
  });

  test('a folder from FUNNY_BROWSE_ROOTS cannot be removed', async () => {
    process.env.FUNNY_BROWSE_ROOTS = OUTSIDE;
    const res = await browseApp.request(`/allowed-roots?path=${encodeURIComponent(OUTSIDE)}`, {
      method: 'DELETE',
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('root-from-env');
  });
});
