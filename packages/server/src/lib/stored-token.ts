/**
 * How the server keeps a bearer credential it issued: a runner's token, a
 * runner invite token, an organization invite link.
 *
 * The database holds its SHA-256, which is what a presented token is looked up
 * by, and a copy encrypted with the keyring for the callers that must show the
 * same token again (a machine that registers twice, a link copied from the
 * list). Reading the database alone therefore gives no usable credential. The
 * tokens are random (at least 190 bits), so a plain hash cannot be guessed.
 */

import { createHash } from 'node:crypto';

import { decrypt, encrypt } from './crypto.js';

export interface StoredToken {
  /** What a presented token is looked up by. */
  tokenHash: string;
  /** The token itself, encrypted with the server's keyring. */
  tokenEnc: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function storeToken(token: string): StoredToken {
  return { tokenHash: hashToken(token), tokenEnc: encrypt(token) };
}

/**
 * The token of a stored row, or null when its copy cannot be read (the keyring
 * was lost or replaced). The token itself still works then: it is recognized by
 * its hash.
 */
export function readStoredToken(row: {
  tokenHash: string | null;
  tokenEnc: string | null;
}): string | null {
  if (!row.tokenEnc) return null;
  const token = decrypt(row.tokenEnc);
  return token !== null && hashToken(token) === row.tokenHash ? token : null;
}
