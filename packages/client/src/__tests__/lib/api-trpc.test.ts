import { describe, test, expect, vi, beforeEach } from 'bun:test';

import { stubGlobal } from '@funny/test-kit';

// Mock fetch before importing the API, like api.test.ts.
const mockFetch = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();
stubGlobal('fetch', mockFetch);

const { automationsApi } = await import('@/lib/api/automations');
const { pipelinesApi } = await import('@/lib/api/pipelines');
const { threadsApi } = await import('@/lib/api/threads');
const { profileApi } = await import('@/lib/api/profile');
const { teamApi } = await import('@/lib/api/team');
const { projectRunnersApi } = await import('@/lib/api/project-runners');
const { personalTokensApi } = await import('@/lib/api/personal-tokens');
const { trpc, trpcCall } = await import('@/lib/api/_trpc');
const { useCircuitBreakerStore } = await import('@/stores/circuit-breaker-store');

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function trpcError(
  status: number,
  code: string,
  message: string,
  extra: Record<string, unknown> = {},
) {
  return json(
    { error: { message, code: -32000, ...extra, data: { code, httpStatus: status } } },
    status,
  );
}

function lastCall(): [string, RequestInit] {
  const call = mockFetch.mock.calls.at(-1);
  if (!call) throw new Error('fetch was not called');
  return call;
}

describe('tRPC procedure calls (automations)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('a query is a GET with the input in ?input= and unwraps result.data', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: [{ id: 'a1' }] } }));

    const result = await automationsApi.listAutomations('p1');

    expect<unknown>(result._unsafeUnwrap()).toEqual([{ id: 'a1' }]);
    const [url, init] = lastCall();
    expect(url).toContain('/api/trpc/automations.list?input=');
    expect(decodeURIComponent(url.split('?input=')[1])).toBe('{"projectId":"p1"}');
    expect(init.method).toBe('GET');
  });

  test('a mutation is a POST with the input as JSON body', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: { id: 'a1', enabled: false } } }));

    const result = await automationsApi.updateAutomation('a1', { enabled: false });

    expect<unknown>(result._unsafeUnwrap()).toEqual({ id: 'a1', enabled: false });
    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/automations\.update$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ id: 'a1', data: { enabled: false } });
  });

  test('a procedure failure becomes the same DomainError a REST call produces', async () => {
    mockFetch.mockResolvedValueOnce(trpcError(404, 'NOT_FOUND', 'Not found'));

    const result = await automationsApi.getAutomation('a1');

    expect(result._unsafeUnwrapErr()).toEqual({ type: 'NOT_FOUND', message: 'Not found' });
  });

  test('a procedure the server does not have says the server is an older version', async () => {
    const message = 'No procedure found on path "automations.get"';
    mockFetch.mockResolvedValueOnce(trpcError(404, 'NOT_FOUND', message));

    const result = await automationsApi.getAutomation('a1');

    expect(result._unsafeUnwrapErr()).toEqual({
      type: 'NOT_FOUND',
      message,
      friendlyMessage: expect.stringContaining('older version of funny'),
    });
  });

  test('a friendly message from the server reaches the caller', async () => {
    mockFetch.mockResolvedValueOnce(
      trpcError(502, 'BAD_GATEWAY', 'runner offline', {
        friendlyMessage: 'Your runner is offline',
      }),
    );

    const result = await automationsApi.triggerAutomation('a1');

    expect(result._unsafeUnwrapErr()).toEqual({
      type: 'INTERNAL',
      message: 'runner offline',
      friendlyMessage: 'Your runner is offline',
    });
  });

  test('a body that is not a tRPC answer fails the call instead of hanging', async () => {
    mockFetch.mockResolvedValueOnce(json([{ id: 'a1' }]));

    const result = await automationsApi.listAutomations();

    expect(result._unsafeUnwrapErr()).toEqual({
      type: 'INTERNAL',
      message: 'Malformed response from automations.list',
    });
  });

  test('an open circuit fails fast without a request', async () => {
    useCircuitBreakerStore.setState({ state: 'open' });

    const result = await automationsApi.listAutomations();

    expect(result._unsafeUnwrapErr()).toMatchObject({
      type: 'INTERNAL',
      message: 'Server unavailable (circuit open)',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('a network failure counts toward the circuit breaker like REST', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await automationsApi.listAutomations();

    expect(result._unsafeUnwrapErr().type).toBe('INTERNAL');
    expect(useCircuitBreakerStore.getState().failureCount).toBe(1);
  });

  test('aborting a call aborts the request and does not count as a failure', async () => {
    mockFetch.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const controller = new AbortController();

    const pending = trpcCall(() =>
      trpc.automations.list.query(undefined, { signal: controller.signal }),
    );
    controller.abort();
    const result = await pending;

    expect(result._unsafeUnwrapErr()).toEqual({ type: 'INTERNAL', message: 'Request aborted' });
    expect(useCircuitBreakerStore.getState().failureCount).toBe(0);
  });
});

describe('tRPC procedure calls (pipelines)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('listPipelines is a tRPC query', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: [{ id: 'pl1' }] } }));

    const result = await pipelinesApi.listPipelines('p1');

    expect<unknown>(result._unsafeUnwrap()).toEqual([{ id: 'pl1' }]);
    const [url] = lastCall();
    expect(url).toContain('/api/trpc/pipelines.list?input=');
    expect(decodeURIComponent(url.split('?input=')[1])).toBe('{"projectId":"p1"}');
  });

  test('answering an approval gate stays REST (the server may proxy it to a runner)', async () => {
    mockFetch.mockResolvedValueOnce(json({ ok: true }));

    await pipelinesApi.respondToApproval('ap/1', { decision: 'approve' });

    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/pipelines\/approvals\/ap%2F1\/respond$/);
    expect(init.method).toBe('POST');
  });
});

describe('tRPC procedure calls (threads)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('getThread is a tRPC query carrying the id and the message window', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: { id: 't1', messages: [] } } }));
    const controller = new AbortController();

    const result = await threadsApi.getThread('t1', 30, controller.signal, { messageProgress: 1 });

    expect<unknown>(result._unsafeUnwrap()).toEqual({ id: 't1', messages: [] });
    const [url, init] = lastCall();
    expect(url).toContain('/api/trpc/threads.get?input=');
    expect(JSON.parse(decodeURIComponent(url.split('?input=')[1]))).toEqual({
      id: 't1',
      messageLimit: 30,
      messageProgress: 1,
      imageRefs: true,
    });
    expect(init.signal).toBeDefined();
  });

  test('archiveThread is an update mutation with the field in data', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: { id: 't1', archived: true } } }));

    await threadsApi.archiveThread('t1', true);

    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/threads\.update$/);
    expect(JSON.parse(String(init.body))).toEqual({ id: 't1', data: { archived: true } });
  });

  test('agent operations stay REST: stopThread posts to the runner-proxied route', async () => {
    mockFetch.mockResolvedValueOnce(json({ ok: true }));

    await threadsApi.stopThread('t1');

    expect(lastCall()[0]).toMatch(/\/api\/threads\/t1\/stop$/);
  });
});

describe('tRPC procedure calls (profile and settings)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('getProfile is the profile.get query; completeSetup is an update mutation', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: { userId: 'u1' } } }));
    await profileApi.getProfile();
    expect(lastCall()[0]).toMatch(/\/api\/trpc\/profile\.get$/);

    mockFetch.mockResolvedValueOnce(json({ result: { data: { setupCompleted: true } } }));
    await profileApi.completeSetup();
    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/profile\.update$/);
    expect(JSON.parse(String(init.body))).toEqual({ setupCompleted: true });
  });

  test('a non-admin reading SMTP gets the 403 as a FORBIDDEN DomainError', async () => {
    mockFetch.mockResolvedValueOnce(trpcError(403, 'FORBIDDEN', 'Forbidden: admin required'));

    const result = await teamApi.getSmtpSettings();

    expect(result._unsafeUnwrapErr()).toEqual({
      type: 'FORBIDDEN',
      message: 'Forbidden: admin required',
    });
  });
});

describe('tRPC procedure calls (runners)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('deleteRunner is the runners.remove mutation', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: { ok: true } } }));

    await teamApi.deleteRunner('r1');

    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/runners\.remove$/);
    expect(JSON.parse(String(init.body))).toEqual({ runnerId: 'r1' });
  });

  test("someone else's project's runner settings answer NOT_FOUND", async () => {
    mockFetch.mockResolvedValueOnce(trpcError(404, 'NOT_FOUND', 'Project not found'));

    const result = await projectRunnersApi.getProjectRunnerSettings('p1');

    expect(result._unsafeUnwrapErr()).toEqual({ type: 'NOT_FOUND', message: 'Project not found' });
    expect(lastCall()[0]).toContain('/api/trpc/projectRunners.settings?input=');
  });
});

describe('tRPC procedure calls (personal tokens)', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    useCircuitBreakerStore.setState({ state: 'closed', failureCount: 0, cooldownTimer: null });
  });

  test('list is the personalTokens.list query', async () => {
    mockFetch.mockResolvedValueOnce(json({ result: { data: [{ id: 'k1' }] } }));

    const result = await personalTokensApi.listPersonalTokens();

    expect<unknown>(result._unsafeUnwrap()).toEqual([{ id: 'k1' }]);
    const [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/personalTokens\.list$/);
    expect(init.method).toBe('GET');
  });

  test('create and revoke are mutations carrying their input', async () => {
    mockFetch.mockResolvedValueOnce(
      json({ result: { data: { token: 'funny_pat_x', info: { id: 'k1' } } } }),
    );
    const created = await personalTokensApi.createPersonalToken({ name: 'CI', days: 30 });
    expect(created._unsafeUnwrap().token).toBe('funny_pat_x');
    let [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/personalTokens\.create$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ name: 'CI', days: 30 });

    mockFetch.mockResolvedValueOnce(json({ result: { data: { ok: true } } }));
    await personalTokensApi.revokePersonalToken('k1');
    [url, init] = lastCall();
    expect(url).toMatch(/\/api\/trpc\/personalTokens\.revoke$/);
    expect(JSON.parse(String(init.body))).toEqual({ id: 'k1' });
  });

  test("revoking someone else's token answers NOT_FOUND", async () => {
    mockFetch.mockResolvedValueOnce(trpcError(404, 'NOT_FOUND', 'Token not found'));

    const result = await personalTokensApi.revokePersonalToken('k9');

    expect(result._unsafeUnwrapErr()).toEqual({ type: 'NOT_FOUND', message: 'Token not found' });
  });
});
