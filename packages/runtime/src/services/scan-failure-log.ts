/**
 * @domain subdomain: Runner ↔ Server Communication
 * @domain subdomain-type: supporting
 * @domain type: module
 * @domain layer: application
 *
 * How a scanner that polls the server logs its failures. A server that does
 * not answer is expected (it restarts) and the scanner tries again, so its
 * timeouts are one warning per outage. Any other failure is an error.
 */

import { errorMessage } from '@funny/shared/errors';

import { log } from '../lib/logger.js';
import { ServerTimeoutError } from './server-session.js';

export interface ScanFailureLog {
  failed(message: string, cause: unknown): void;
  /** The server answered: the outage, if there was one, is over. */
  answered(): void;
}

export function createScanFailureLog(namespace: string): ScanFailureLog {
  let warned = false;
  return {
    failed(message, cause) {
      const error = errorMessage(cause);
      if (!(cause instanceof ServerTimeoutError)) {
        log.error(message, { namespace, error });
        return;
      }
      if (warned) return;
      warned = true;
      log.warn('No answer from the server to a scan; it will be tried again', {
        namespace,
        scan: message,
        error,
      });
    },
    answered() {
      warned = false;
    },
  };
}
