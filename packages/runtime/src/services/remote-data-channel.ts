import { createPermitPool } from '@funny/shared/async';
import type { DataOperationName } from '@funny/shared/runner-data-operations';

import { DataRequestTimeoutError } from '../lib/data-request-timeout-error.js';
import type { ServerCallOptions } from './server-interfaces.js';

export interface RemoteDataTransport {
  request<Body extends object>(
    eventType: DataOperationName,
    payload: Body,
    options?: ServerCallOptions,
  ): Promise<any>;
}

const MAX_CONCURRENT_REQUESTS = 20;
const ACQUIRE_TIMEOUT_MS = 20_000;
let transport: RemoteDataTransport | null = null;
const slots = createPermitPool(MAX_CONCURRENT_REQUESTS);

export function configureRemoteDataTransport(next: RemoteDataTransport | null): void {
  transport = next;
}

export async function sendRemoteData<Body extends object>(
  eventType: DataOperationName,
  payload: Body,
  options: ServerCallOptions = {},
): Promise<any> {
  // It may wait for a whole outage: holding a shared slot meanwhile would block
  // every other operation, and waiting for one could fail it. Callers send
  // these one at a time per thread, so they need no slot to be bounded.
  if (options.untilAnswered) return activeTransport().request(eventType, payload, options);
  const release = await slots.acquire({
    timeoutMs: ACQUIRE_TIMEOUT_MS,
    // Every slot is held by a request the server has not answered.
    timeoutError: () => new DataRequestTimeoutError(eventType, 'Data slot acquire timed out'),
  });
  try {
    return await activeTransport().request(eventType, payload);
  } finally {
    release();
  }
}

function activeTransport(): RemoteDataTransport {
  if (!transport) throw new Error('gRPC runner transport not initialized');
  return transport;
}
