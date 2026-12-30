import type { SecretRequestView } from '@/lib/api/secret-requests';

import type { DataLayer } from '../data-layer';
import { getDataLayer } from '../runtime';
import { secretRequestKey } from './queries';

/** A secret request as the server answers it, for tests and stories. */
export function buildSecretRequest(overrides: Partial<SecretRequestView> = {}): SecretRequestView {
  return {
    id: 'req-1',
    threadId: 'thread-1',
    name: 'STRIPE_API_KEY',
    reason: 'Run the billing integration tests against the Stripe test account',
    delivery: 'secret',
    state: 'pending',
    expiresAt: '2026-12-03T10:30:00.000Z',
    createdAt: '2026-12-03T10:00:00.000Z',
    answeredAt: null,
    shared: false,
    canAnswer: true,
    canShare: false,
    sandbox: false,
    replacesPersonal: false,
    ...overrides,
  };
}

/** Put a request in the session's cache, as if the server had answered it. */
export function seedSecretRequest(view: SecretRequestView, layer: DataLayer = getDataLayer()) {
  layer.queryClient.setQueryData(secretRequestKey(view.threadId, view.id), view);
}
