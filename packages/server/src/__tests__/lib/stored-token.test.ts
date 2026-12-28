/** What the server shows again of a credential it issued, and when it cannot. */
import { expect, test } from 'bun:test';

import { useTemporaryKeyring } from '../services/github-app/helpers.js';

useTemporaryKeyring();
const { hashToken, readStoredToken, storeToken } = await import('../../lib/stored-token.js');

test('a stored token is read back, and neither column holds it in clear', () => {
  const stored = storeToken('frt_secret');
  expect(readStoredToken(stored)).toBe('frt_secret');
  expect(JSON.stringify(stored)).not.toContain('frt_secret');
  expect(stored.tokenHash).toBe(hashToken('frt_secret'));
});

test('no copy, or one the keyring cannot read, gives nothing', () => {
  const { tokenHash } = storeToken('frt_secret');
  expect(readStoredToken({ tokenHash, tokenEnc: null })).toBeNull();
  expect(readStoredToken({ tokenHash, tokenEnc: 'written-with-a-lost-key' })).toBeNull();
});

test("a copy that is not the row's own token is never shown", () => {
  const { tokenHash } = storeToken('frt_mine');
  const { tokenEnc } = storeToken('frt_of_another_row');
  expect(readStoredToken({ tokenHash, tokenEnc })).toBeNull();
  expect(readStoredToken({ tokenHash: null, tokenEnc })).toBeNull();
});
