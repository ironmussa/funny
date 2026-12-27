import { describe, expect, test } from 'bun:test';

import {
  createGithubGateway,
  type GithubCall,
  githubRoute,
  type GithubCallEvent,
  type ReadPolicy,
} from '../github-api/index.js';
import {
  admit,
  cooldownUntil,
  isRateLimitRefusal,
  OPEN_GATE,
  PROBE_TIMEOUT_MS,
  settle,
} from '../github-api/rate-limit-gate.js';
import { fakeFetch } from './helpers/test-helpers.js';

const AUTH = 'Bearer tok';
const UI: ReadPolicy = { freshMs: 10_000, negativeMs: 60_000, serveStale: true };

type Handler = (path: string, init: RequestInit | undefined) => Response | Promise<Response>;

/** A gateway over a fake GitHub, with a clock the test moves. */
function harness(handler: Handler) {
  const calls: Array<{ path: string; headers: Headers; method: string }> = [];
  let time = 1_000_000;
  const events: GithubCallEvent[] = [];
  const gateway = createGithubGateway({
    now: () => time,
    fetch: fakeFetch(async (url, init) => {
      const path = url.replace('https://api.github.com', '');
      calls.push({ path, headers: new Headers(init?.headers), method: init?.method ?? 'GET' });
      return handler(path, init);
    }),
  });
  gateway.subscribe((event) => events.push(event));
  return {
    gateway,
    calls,
    events,
    advance: (ms: number) => (time += ms),
    get: (path: string, read: ReadPolicy = UI, authorization: string | null = AUTH) =>
      gateway.request({ path, authorization, read }).then((r) => r._unsafeUnwrap()),
  };
}

const json = (body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) =>
  new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });

describe('GitHub gateway: reads', () => {
  test('concurrent reads of one thing are one request to GitHub', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const h = harness(async () => {
      await gate;
      return json({ n: 1 });
    });

    const reads = [h.get('/repos/o/r'), h.get('/repos/o/r'), h.get('/repos/o/r')];
    release();
    const bodies = await Promise.all(reads.map(async (r) => (await r).json()));

    expect(bodies).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
    expect(h.calls).toHaveLength(1);
    expect(h.events.map((e) => e.outcome).sort()).toEqual(['network', 'shared', 'shared']);
  });

  test('a fresh answer is served without asking; after that GitHub confirms it with a 304', async () => {
    const h = harness((_path, init) =>
      new Headers(init?.headers).get('if-none-match') === '"v1"'
        ? new Response(null, { status: 304 })
        : json({ n: 1 }, { headers: { etag: '"v1"', link: '<next>; rel="next"' } }),
    );

    await h.get('/repos/o/r/pulls');
    h.advance(UI.freshMs - 1);
    const fresh = await h.get('/repos/o/r/pulls');
    expect(h.calls).toHaveLength(1);
    expect(fresh.headers.get('x-funny-cache')).toBe('hit');

    h.advance(2);
    const confirmed = await h.get('/repos/o/r/pulls');
    expect(h.calls).toHaveLength(2);
    expect(confirmed.status).toBe(200);
    expect(confirmed.headers.get('link')).toBe('<next>; rel="next"');
    expect(await confirmed.json()).toEqual({ n: 1 });

    // The 304 renewed the fresh window.
    await h.get('/repos/o/r/pulls');
    expect(h.calls).toHaveLength(2);
    expect(h.events.map((e) => e.outcome)).toEqual(['network', 'fresh', 'revalidated', 'fresh']);
  });

  test('a "not found" is kept for the policy\'s time, then asked again', async () => {
    const h = harness(() => json({ message: 'No commit found' }, { status: 422 }));

    expect((await h.get('/repos/o/r/commits?sha=abc')).status).toBe(422);
    expect((await h.get('/repos/o/r/commits?sha=abc')).status).toBe(422);
    expect(h.calls).toHaveLength(1);

    h.advance(UI.negativeMs + 1);
    await h.get('/repos/o/r/commits?sha=abc');
    expect(h.calls).toHaveLength(2);
  });

  test('a policy that keeps no "not found" asks every time, and a 5xx is never kept', async () => {
    const statuses = [404, 404, 502, 502];
    const h = harness(() => json({}, { status: statuses.shift() }));
    const strict: ReadPolicy = { freshMs: 10_000, negativeMs: 0, serveStale: false };

    await h.get('/a', strict);
    await h.get('/a', strict);
    await h.get('/b', UI);
    await h.get('/b', UI);

    expect(h.calls).toHaveLength(4);
  });

  test('an answer is never given to another credential, nor to another Accept', async () => {
    const h = harness((_path, init) =>
      json({ as: new Headers(init?.headers).get('authorization') }),
    );

    await h.get('/repos/o/r', UI, 'Bearer a');
    const other = await h.get('/repos/o/r', UI, 'Bearer b');
    await h.gateway.request({
      path: '/repos/o/r',
      authorization: 'Bearer a',
      read: UI,
      headers: { Accept: 'application/vnd.github.raw+json' },
    });

    expect(await other.json()).toEqual({ as: 'Bearer b' });
    expect(h.calls).toHaveLength(3);
  });

  test('the last answer stands in when GitHub is unreachable, only if the policy allows it', async () => {
    let down = false;
    const h = harness(() => {
      if (down) throw new Error('ECONNRESET');
      return json({ n: 1 });
    });
    const strict: ReadPolicy = { freshMs: 10, negativeMs: 0, serveStale: false };

    await h.get('/ui');
    await h.get('/strict', strict);
    down = true;
    h.advance(UI.freshMs + 1);

    expect(await (await h.get('/ui')).json()).toEqual({ n: 1 });
    const failed = await h.gateway.request({ path: '/strict', authorization: AUTH, read: strict });
    expect(failed._unsafeUnwrapErr().kind).toBe('network');
  });

  test('a body is given back byte for byte', async () => {
    const bytes = new Uint8Array([0, 255, 128, 10, 13]);
    const h = harness(() => new Response(bytes, { headers: { etag: '"b"' } }));

    await h.get('/repos/o/r/contents/logo.png');
    const kept = await h.get('/repos/o/r/contents/logo.png');

    expect(new Uint8Array(await kept.arrayBuffer())).toEqual(bytes);
  });

  test('a call that GitHub does not answer in time ends as a timeout', async () => {
    const h = harness(() => new Promise<Response>(() => {}));
    const result = await h.gateway.request({ path: '/slow', authorization: AUTH, timeoutMs: 20 });
    expect(result._unsafeUnwrapErr().kind).toBe('timeout');
  });
});

describe('GitHub gateway: a connection that hangs', () => {
  /** A GitHub that leaves its first `hangs` requests without an answer. */
  function hanging(hangs: number, then: () => Response = () => json({ n: 1 })) {
    const signals: Array<AbortSignal | null | undefined> = [];
    const gateway = createGithubGateway({
      answerTimeoutMs: 20,
      timeoutMs: 500,
      fetch: fakeFetch(async (_url, init) => {
        signals.push(init?.signal);
        return signals.length > hangs ? then() : new Promise<Response>(() => {});
      }),
    });
    const ask = (call: Partial<GithubCall>) =>
      gateway.request({ path: '/graphql', authorization: AUTH, ...call });
    return { ask, signals };
  }

  test('a read is asked once more, and the request that hung is cancelled', async () => {
    for (const call of [{}, { method: 'POST', reads: true, body: '{}' }]) {
      const h = hanging(1);
      const answer = (await h.ask(call))._unsafeUnwrap();
      expect(await answer.json()).toEqual({ n: 1 });
      expect(h.signals.map((s) => s?.aborted)).toEqual([true, false]);
    }
  });

  test('a read without an answer twice ends as a timeout that names GitHub', async () => {
    const h = hanging(Number.POSITIVE_INFINITY);
    const error = (await h.ask({}))._unsafeUnwrapErr();
    expect(error).toEqual({ kind: 'timeout', message: 'GitHub did not answer GET /graphql' });
    expect(h.signals).toHaveLength(2);
  });

  test('a write is never asked again', async () => {
    const h = hanging(1);
    const result = await h.ask({ method: 'POST', body: '{}', timeoutMs: 100 });
    expect(result._unsafeUnwrapErr().kind).toBe('timeout');
    expect(h.signals).toHaveLength(1);
  });

  test('a caller that cancels ends the read without another try', async () => {
    const h = hanging(Number.POSITIVE_INFINITY);
    const caller = new AbortController();
    const pending = h.ask({ method: 'POST', reads: true, signal: caller.signal });
    caller.abort();
    expect((await pending)._unsafeUnwrapErr().kind).toBe('aborted');
    await Bun.sleep(40);
    expect(h.signals.length).toBeLessThanOrEqual(1);
  });

  test('a body that takes longer than the wait for an answer is read to its end', async () => {
    const slowBody = () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            await Bun.sleep(60);
            controller.enqueue(new TextEncoder().encode('log'));
            controller.close();
          },
        }),
      );
    const h = hanging(0, slowBody);
    expect(await (await h.ask({}))._unsafeUnwrap().text()).toBe('log');
    expect(h.signals).toHaveLength(1);
  });
});

describe('GitHub gateway: rate limit', () => {
  const limited = () =>
    json({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '30' } });

  test('a rate limit stops every read of the credential until the time GitHub named', async () => {
    let answer: () => Response = limited;
    const h = harness(() => answer());

    expect((await h.get('/repos/o/r/pulls')).status).toBe(429);
    const refused = await h.get('/repos/o/r/issues');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(h.calls).toHaveLength(1);

    // Another credential, and the same one's search limit, are not stopped.
    answer = () => json([]);
    await h.get('/repos/o/r/issues', UI, 'Bearer other');
    await h.get('/search/issues?q=x');
    expect(h.calls).toHaveLength(3);
    expect(h.events.map((e) => e.outcome)).toEqual(['limited', 'refused', 'network', 'network']);
  });

  test('after the wait one read probes; its answer lets the others through', async () => {
    let answer: () => Response | Promise<Response> = limited;
    const h = harness(() => answer());
    await h.get('/a');

    h.advance(30_000);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    answer = async () => {
      await held;
      return json({ ok: true });
    };
    const probe = h.get('/a');
    // While the probe is out, another read is still refused.
    expect((await h.get('/b')).status).toBe(429);
    release();
    expect((await probe).status).toBe(200);

    expect((await h.get('/b')).status).toBe(200);
    expect(h.calls.map((c) => c.path)).toEqual(['/a', '/a', '/b']);
  });

  test('a write is never refused here, and its rate limit stops the reads', async () => {
    const h = harness((path) => (path === '/write' ? limited() : json({})));

    const write = () =>
      h.gateway
        .request({ method: 'POST', path: '/write', authorization: AUTH, body: '{}' })
        .then((r) => r._unsafeUnwrap().status);
    expect(await write()).toBe(429);
    expect(await write()).toBe(429);
    expect((await h.get('/read')).status).toBe(429);

    expect(h.calls.map((c) => c.path)).toEqual(['/write', '/write']);
  });

  test('a kept answer stands in while the credential waits', async () => {
    let answer: () => Response = () => json({ n: 1 }, { headers: { etag: '"v"' } });
    const h = harness(() => answer());
    await h.get('/a');

    answer = limited;
    h.advance(UI.freshMs + 1);
    expect(await (await h.get('/a')).json()).toEqual({ n: 1 });
    h.advance(UI.freshMs + 1);
    expect(await (await h.get('/a')).json()).toEqual({ n: 1 });

    expect(h.calls).toHaveLength(2);
    expect(h.events.at(-1)?.outcome).toBe('stale');
  });
});

describe('rate-limit gate', () => {
  test('cooling refuses until its time, then one read probes', () => {
    const cooling = settle(OPEN_GATE, { kind: 'limited', until: 500 }, false, 100);
    expect(admit(cooling, 499).admission).toEqual({ kind: 'refuse', retryAfterMs: 1 });

    const probing = admit(cooling, 500);
    expect(probing.admission.kind).toBe('probe');
    expect(admit(probing.state, 501).admission.kind).toBe('refuse');
    // A probe that never settled is given up on.
    expect(admit(probing.state, 500 + PROBE_TIMEOUT_MS).admission.kind).toBe('probe');
  });

  test("only the probe's answer ends a cooldown", () => {
    const probing = admit({ kind: 'cooling', until: 0 }, 10).state;
    expect(settle(probing, { kind: 'answered' }, false, 20)).toEqual(probing);
    expect(settle(probing, { kind: 'answered' }, true, 20)).toEqual(OPEN_GATE);
    expect(settle(probing, { kind: 'failed' }, true, 20)).toEqual({ kind: 'cooling', until: 20 });
    expect(settle(probing, { kind: 'limited', until: 900 }, true, 20)).toEqual({
      kind: 'cooling',
      until: 900,
    });
  });

  test('a later limit never shortens a cooldown', () => {
    const state = settle(
      { kind: 'cooling', until: 900 },
      { kind: 'limited', until: 300 },
      false,
      0,
    );
    expect(state).toEqual({ kind: 'cooling', until: 900 });
  });

  test('tells a rate limit from a refusal, and bounds the wait', () => {
    const h = (init: Record<string, string>) => new Headers(init);
    expect(isRateLimitRefusal(403, h({}), 'Resource not accessible')).toBe(false);
    expect(isRateLimitRefusal(403, h({ 'x-ratelimit-remaining': '0' }), '')).toBe(true);
    expect(isRateLimitRefusal(403, h({}), 'You have exceeded a secondary rate limit')).toBe(true);
    expect(isRateLimitRefusal(429, h({}), '')).toBe(true);

    expect(cooldownUntil(h({ 'retry-after': '30' }), 1_000)).toBe(31_000);
    expect(cooldownUntil(h({ 'x-ratelimit-reset': '10' }), 4_000)).toBe(10_000);
    expect(cooldownUntil(h({ 'retry-after': '99999' }), 0)).toBe(15 * 60_000);
    expect(cooldownUntil(h({}), 0)).toBe(60_000);
  });
});

describe('githubRoute', () => {
  test('drops the values of a path', () => {
    expect(githubRoute('/repos/acme/app/pulls/12/files?per_page=100')).toBe(
      '/repos/:owner/:repo/pulls/:n/files',
    );
    expect(githubRoute('/repos/acme/app/commits/cffb3c682')).toBe(
      '/repos/:owner/:repo/commits/:sha',
    );
    expect(githubRoute('/repos/acme/app/contents/src/a.ts?ref=main')).toBe(
      '/repos/:owner/:repo/contents/*',
    );
    expect(githubRoute('/graphql')).toBe('/graphql');
  });
});
