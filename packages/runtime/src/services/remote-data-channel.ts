import { createPermitPool } from '@funny/shared/async';
import type { DataOperationName } from '@funny/shared/runner-data-operations';

import { DataRequestTimeoutError } from '../lib/data-request-timeout-error.js';

export interface RemoteDataTransport {
  request<Body extends object>(eventType: DataOperationName, payload: Body): Promise<any>;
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
): Promise<any> {
  const release = await slots.acquire({
    timeoutMs: ACQUIRE_TIMEOUT_MS,
    // Every slot is held by a request the server has not answered.
    timeoutError: () => new DataRequestTimeoutError(eventType, 'Data slot acquire timed out'),
  });
  try {
    if (!transport) throw new Error('gRPC runner transport not initialized');
    return await transport.request(eventType, payload);
  } finally {
    release();
  }
}
