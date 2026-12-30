/**
 * The card of a `funny_request_secret` call (openspec agent-secret-requests):
 * the owner answers on it and the value is cleared once sent; anyone else sees
 * what was asked with no input; a refused request shows why.
 */
import { beforeEach, describe, expect, test, vi, mock, type Mock } from 'bun:test';

import type { SecretRequestView } from '@funny/shared/contracts/secret-requests';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const mocks = {
  request: undefined as SecretRequestView | undefined,
  answer: vi.fn() as Mock<(...args: any[]) => any>,
  decline: vi.fn() as Mock<(...args: any[]) => any>,
  approve: vi.fn() as Mock<(...args: any[]) => any>,
};

mock.module('@/data/secret-requests/hooks', () => ({
  useSecretRequest: () => ({ request: mocks.request, failed: false }),
}));
mock.module('@/data/secret-requests/actions', () => ({
  answerSecretRequest: (...args: unknown[]) => mocks.answer(...args),
  approveSecretDeletion: (...args: unknown[]) => mocks.approve(...args),
  declineSecretRequest: (...args: unknown[]) => mocks.decline(...args),
}));
mock.module('@/stores/thread-context', () => ({
  useThreadId: () => 't1',
  ThreadProvider: unmockedExport,
  useOptionalThreadId: unmockedExport,
  useThreadSelector: unmockedExport,
  useThreadStatus: unmockedExport,
  useThreadProjectId: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadWorktreePath: unmockedExport,
  useThreadWorkspacePath: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));
mock.module('@/lib/toast-error', () => ({ toastError: vi.fn() }));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      _key: string,
      fallback?: string | Record<string, unknown>,
      vars?: Record<string, unknown>,
    ) => {
      const text = typeof fallback === 'string' ? fallback : String(_key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars?.[name] ?? ''));
    },
  }),
}));

import { requestIdOf } from '@/components/tool-cards/request-output';
import { SecretRequestCard } from '@/components/tool-cards/SecretRequestCard';

import { unmockedExport } from '../helpers/unmocked-export';

const OUTPUT = JSON.stringify({
  content: [{ type: 'text', text: 'secret_request: req-1\nAsked the user for STRIPE_KEY.' }],
});

const view = (overrides: Partial<SecretRequestView> = {}): SecretRequestView => ({
  id: 'req-1',
  threadId: 't1',
  name: 'STRIPE_KEY',
  reason: 'Run the billing tests',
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
});

beforeEach(() => {
  mocks.request = view();
  mocks.answer = vi.fn(() => okAsync(view({ state: 'delivered', canAnswer: false })));
  mocks.decline = vi.fn(() => okAsync(view({ state: 'declined', canAnswer: false })));
});

describe('requestIdOf', () => {
  test('reads the request id the tool printed', () => {
    expect(requestIdOf(OUTPUT, 'secret_request')).toBe('req-1');
    expect(requestIdOf(OUTPUT, 'phone_request')).toBeNull();
    expect(requestIdOf('no id here', 'secret_request')).toBeNull();
  });
});

describe('SecretRequestCard', () => {
  test('the owner answers and the value is cleared once sent', async () => {
    render(<SecretRequestCard output={OUTPUT} />);
    expect(screen.getByTestId('secret-request-reason-req-1').textContent).toBe(
      'Run the billing tests',
    );
    const input = screen.getByTestId('secret-request-value-req-1') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: 'sk_live_abc123' } });
    fireEvent.click(screen.getByTestId('secret-request-save-req-1'));

    await waitFor(() => expect(mocks.answer).toHaveBeenCalledTimes(1));
    expect(mocks.answer.mock.calls[0][0]).toEqual({
      id: 't1',
      requestId: 'req-1',
      value: 'sk_live_abc123',
      shared: false,
      allowInSandbox: false,
    });
    await waitFor(() => expect(input.value).toBe(''));
  });

  test('the eye shows the pasted value, and hides it again', () => {
    render(<SecretRequestCard output={OUTPUT} />);
    const input = screen.getByTestId('secret-request-value-req-1') as HTMLInputElement;
    const reveal = screen.getByTestId('secret-request-reveal-req-1');
    expect(reveal).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(reveal);
    expect(input.type).toBe('text');
    expect(reveal).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(reveal);
    expect(input.type).toBe('password');
  });

  test('declining sends no value', async () => {
    render(<SecretRequestCard output={OUTPUT} />);
    fireEvent.click(screen.getByTestId('secret-request-decline-req-1'));
    await waitFor(() => expect(mocks.decline).toHaveBeenCalledWith('t1', 'req-1'));
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  test('someone who is not the owner sees the request and no input', () => {
    mocks.request = view({ canAnswer: false });
    render(<SecretRequestCard output={OUTPUT} />);
    expect(screen.queryByTestId('secret-request-value-req-1')).toBeNull();
    expect(screen.getByTestId('secret-request-outcome-req-1').textContent).toContain(
      "thread owner's answer",
    );
  });

  test('a deletion asks for no value, and deletes only when the owner approves', async () => {
    mocks.request = view({ delivery: 'delete', shared: true });
    mocks.approve = vi.fn(() => okAsync(view({ delivery: 'delete', state: 'delivered' })));
    render(<SecretRequestCard output={OUTPUT} />);
    expect(screen.queryByTestId('secret-request-value-req-1')).toBeNull();
    expect(screen.getByTestId('secret-request-delete-help-req-1').textContent).toContain(
      'every member of the project loses it',
    );
    expect(mocks.approve).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('secret-request-delete-req-1'));
    await waitFor(() => expect(mocks.approve).toHaveBeenCalledWith('t1', 'req-1'));
    expect(mocks.answer).not.toHaveBeenCalled();
  });

  test('a deletion can be declined, and a sharee sees no button', async () => {
    mocks.request = view({ delivery: 'delete' });
    const { unmount } = render(<SecretRequestCard output={OUTPUT} />);
    fireEvent.click(screen.getByTestId('secret-request-decline-req-1'));
    await waitFor(() => expect(mocks.decline).toHaveBeenCalledWith('t1', 'req-1'));
    unmount();

    mocks.request = view({ delivery: 'delete', canAnswer: false });
    render(<SecretRequestCard output={OUTPUT} />);
    expect(screen.queryByTestId('secret-request-delete-req-1')).toBeNull();
  });

  test('a refused request shows why', () => {
    const refused = JSON.stringify({
      content: [{ type: 'text', text: 'This name is reserved.' }],
      isError: true,
    });
    render(<SecretRequestCard output={refused} />);
    expect(screen.getByTestId('secret-request-card-refused').textContent).toContain(
      'This name is reserved.',
    );
  });
});
