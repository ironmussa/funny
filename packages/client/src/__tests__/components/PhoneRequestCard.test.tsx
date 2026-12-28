/** An agent's request for a phone in its thread (openspec `device-connect-phone`, D9). */
import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { notFound, type DomainError } from '@funny/shared/errors';
import type { PhoneRequestState, PhoneRequestView } from '@funny/shared/phone-connect';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';
import { renderWithProviders } from '../helpers/render';

let request: PhoneRequestView | null = null;
const phoneRequest = vi.fn(
  (_threadId: string, _id: string): ResultAsync<PhoneRequestView, DomainError> =>
    request ? okAsync(request) : errAsync(notFound('Phone request not found')),
);
const declinePhoneRequest = vi.fn((_threadId: string, _id: string) =>
  okAsync({ ...request!, state: 'declined' as const }),
);
const status = vi.fn((_signal?: AbortSignal, _threadId?: string) =>
  okAsync({ available: true, devices: [], avds: [] }),
);
const pairing = vi.fn((_signal?: AbortSignal, _threadId?: string) =>
  okAsync({ pairing: null, discovery: false, host: 'studio-pc', phones: [] }),
);
mock.module('@/lib/api/device', () => ({
  deviceApi: {
    phoneRequest,
    declinePhoneRequest,
    status,
    pairing,
    startPairing: vi.fn(),
    cancelPairing: vi.fn(),
  },
}));
const owner = { id: 'u-1' as string | undefined };
const threadSelectors = await import('@/lib/thread-selectors');
mock.module('@/lib/thread-selectors', () => ({
  ...threadSelectors,
  useThreadById: () => (owner.id ? { id: 'thread-1', userId: owner.id } : undefined),
}));

const { refreshPendingPhoneRequests } = await import('@/data/phone-requests/queries');
const { buildPhoneRequest } = await import('@/data/phone-requests/testing');
const { dispatchToolCard } = await import('@/components/tool-cards/dispatch');
const { useAuthStore } = await import('@/stores/auth-store');
const { ThreadProvider } = await import('@/stores/thread-context');

const OUTPUT = JSON.stringify({
  content: [{ type: 'text', text: 'phone_request: phone-1\nNo phone is free.' }],
});
const show = (output = OUTPUT) =>
  renderWithProviders(
    <ThreadProvider threadId="thread-1">
      {dispatchToolCard({
        name: 'mcp__funny_device__device_connect_phone',
        parsed: { reason: 'What the agent wrote' },
        output,
        displayTime: null,
        renderToolCall: () => null,
      })}
    </ThreadProvider>,
  );
const CARD = 'phone-request-card-phone-1';
const connect = () => screen.queryByTestId('phone-request-connect-phone-1');

beforeEach(() => {
  installTestDataLayer();
  request = buildPhoneRequest();
  owner.id = 'u-1';
  useAuthStore.setState({ user: { id: 'u-1' } as never });
  for (const fn of [phoneRequest, declinePhoneRequest, status, pairing]) fn.mockClear();
});
afterEach(() => {
  cleanup();
  resetTestDataLayer();
});

describe('PhoneRequestCard', () => {
  test('the owner connects a phone from it, on the runner of its thread', async () => {
    show();
    expect(await screen.findByTestId('phone-request-reason-phone-1')).toHaveTextContent(
      'Check that the game answers two fingers at once',
    );
    fireEvent.click(connect()!);
    expect(await screen.findByTestId('connect-phone-dialog')).toBeInTheDocument();
    await waitFor(() => expect(pairing).toHaveBeenCalled());
    expect(status.mock.calls[0][1]).toBe('thread-1');
    expect(pairing.mock.calls[0][1]).toBe('thread-1');
  });

  test('the owner declines', async () => {
    show();
    fireEvent.click(await screen.findByTestId('phone-request-decline-phone-1'));
    await waitFor(() => expect(screen.getByTestId(CARD)).toHaveAttribute('data-state', 'declined'));
    expect(declinePhoneRequest).toHaveBeenCalledWith('thread-1', 'phone-1');
    expect(connect()).toBeNull();
  });

  test('a phone that arrives another way settles the card when the runner says so', async () => {
    show();
    await screen.findByTestId('phone-request-connect-phone-1');
    request = buildPhoneRequest({ state: 'connected', serial: 'R58M1', model: 'Pixel_8' });
    act(() => refreshPendingPhoneRequests());
    await waitFor(() => expect(screen.getByTestId(CARD)).toHaveTextContent('Pixel 8'));
    expect(connect()).toBeNull();
    // Settled: another event reads nothing.
    const reads = phoneRequest.mock.calls.length;
    act(() => refreshPendingPhoneRequests());
    expect(phoneRequest).toHaveBeenCalledTimes(reads);
  });

  test.each<[PhoneRequestState]>([['connected'], ['declined'], ['expired'], ['cancelled']])(
    'a request that is %s cannot be answered',
    async (state) => {
      request = buildPhoneRequest({ state });
      show();
      await waitFor(() => expect(screen.getByTestId(CARD)).toHaveAttribute('data-state', state));
      expect(connect()).toBeNull();
      expect(screen.queryByTestId('phone-request-decline-phone-1')).toBeNull();
    },
  );

  test('someone else sees what was asked, with no way to answer and no request to their runner', async () => {
    owner.id = 'u-2';
    show();
    expect(await screen.findByTestId('phone-request-reason-phone-1')).toHaveTextContent(
      'What the agent wrote',
    );
    expect(connect()).toBeNull();
    expect(phoneRequest).not.toHaveBeenCalled();
  });

  test('a request the runner no longer has offers nothing', async () => {
    request = null;
    show();
    await waitFor(() => expect(phoneRequest).toHaveBeenCalled());
    expect(screen.getByTestId(CARD)).toHaveAttribute('data-state', 'unknown');
    expect(connect()).toBeNull();
  });

  test('a call that got a free phone asks for nothing', () => {
    show(JSON.stringify({ content: [{ type: 'text', text: 'The phone R58M1 is reserved.' }] }));
    expect(screen.queryByTestId(CARD)).toBeNull();
  });
});
