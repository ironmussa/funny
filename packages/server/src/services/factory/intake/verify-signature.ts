/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: domain
 *
 * Constant-time verification of GitHub's `X-Hub-Signature-256` HMAC-SHA256
 * header over the raw request body (openspec factory-definition-and-measurement, D6).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

/** Compute the `sha256=<hex>` signature for a raw webhook body and secret. */
export function signGithubWebhookBody(rawBody: string, secret: string): string {
  return `${PREFIX}${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}

/**
 * Verify `X-Hub-Signature-256` against the raw body in constant time.
 * Returns false on missing header, wrong prefix, bad hex, or mismatched digest.
 */
export function verifyGithubWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined | null,
  secret: string | undefined | null,
): boolean {
  if (!secret || !signatureHeader || !signatureHeader.startsWith(PREFIX)) {
    return false;
  }
  const providedHex = signatureHeader.slice(PREFIX.length);
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}
