/**
 * In-memory emulation of the Railway API subset the adapter uses, shaped after
 * the public GraphQL schema and https://docs.railway.com/sandboxes/http-api.
 * It encodes what those document; it is not a recording of the live service.
 * GraphQL refusals answer HTTP 200 with `errors`, as the live API does.
 */

interface FakeSandbox {
  id: string;
  status: string;
  input: any;
  /** Newest last. */
  sessions: FakeSession[];
}

interface FakeSession {
  name: string;
  body: any;
  running: boolean;
  exitCode: number | null;
  stdin: string;
}

export interface RailwayApiFake {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  requests: Array<{ method: string; path: string; headers: Record<string, string>; body: any }>;
  sandboxes: Map<string, FakeSandbox>;
  /** Checkpoint name → id. */
  checkpoints: Map<string, string>;
  /** The next command answers `running` this many times before it exits with `exitCode`. */
  nextCommand(outcome: { waits?: number; exitCode?: number }): void;
  /** Answers the next request whose path contains `path`. */
  respondOnce(
    path: string,
    status: number,
    body: any,
    opts?: { headers?: Record<string, string>; afterwards?: boolean },
  ): void;
}

const json = (status: number, body: any, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const refused = (message: string) =>
  json(200, {
    errors: [{ message, extensions: { code: 'INTERNAL_SERVER_ERROR' } }],
    data: null,
  });

const PROJECT_ID = 'aaaaaaaa-0000-0000-0000-000000000000';
export const ENVIRONMENT_ID = 'bbbbbbbb-0000-0000-0000-000000000000';
export const VALID_TOKEN = 'railway-project-token';
const GATEWAY = 'https://gateway.test:2226';

export function createRailwayApiFake(): RailwayApiFake {
  const sandboxes = new Map<string, FakeSandbox>();
  const checkpoints = new Map([['funny-runner-0.0.0-test', 'cp_known']]);
  const requests: RailwayApiFake['requests'] = [];
  const queued: Array<{ path: string; response: () => Response; afterwards: boolean }> = [];
  let outcome: { waits: number; exitCode: number } = { waits: 0, exitCode: 0 };
  const waits = new Map<string, number>();
  let counter = 0;

  const isLive = (sandbox: FakeSandbox) => sandbox.status !== 'DESTROYED';

  const createSandbox = (input: any) => {
    if (input.name && [...sandboxes.values()].some((s) => isLive(s) && s.input.name === input.name))
      return refused(`A sandbox named "${input.name}" already exists`);
    if (input.template && !checkpoints.has(input.template.name))
      return refused('Checkpoint not found');
    const id = `sb_${++counter}`;
    sandboxes.set(id, { id, status: 'RUNNING', input, sessions: [] });
    return json(200, { data: { sandboxCreate: { id } } });
  };

  /** GraphQL root fields, matched by name in the query text. */
  const operations: Array<[RegExp, (vars: any) => Response]> = [
    [/sandboxCreate\(/, ({ input }) => createSandbox(input)],
    [
      /sandboxDestroy\(/,
      ({ id }) => {
        sandboxes.get(id)!.status = 'DESTROYED';
        return json(200, { data: { sandboxDestroy: { id } } });
      },
    ],
    [
      /sandboxCheckpointCreate\(/,
      ({ name }) => {
        checkpoints.set(name, `cp_${++counter}`);
        return json(200, { data: { sandboxCheckpointCreate: { id: checkpoints.get(name) } } });
      },
    ],
    [
      /sandboxCheckpointDelete\(/,
      ({ id }) => {
        for (const [key, value] of checkpoints) if (value === id) checkpoints.delete(key);
        return json(200, { data: { sandboxCheckpointDelete: true } });
      },
    ],
    [
      /sandboxCheckpoints\(/,
      () =>
        json(200, {
          data: { sandboxCheckpoints: [...checkpoints].map(([key, id]) => ({ id, key })) },
        }),
    ],
    [
      /sandboxSessions\(/,
      // Pages of one, so the adapter has to follow the cursor.
      ({ id, after }) => {
        const all = sandboxes.get(id)!.sessions;
        const index = after ? Number(after) : 0;
        return json(200, {
          data: {
            sandboxSessions: {
              edges: all.slice(index, index + 1).map(({ name, running, exitCode }) => ({
                node: { name, runState: { running, exitCode } },
              })),
              pageInfo: { hasNextPage: index + 1 < all.length, endCursor: String(index + 1) },
            },
          },
        });
      },
    ],
    [
      /sandboxes\(/,
      () =>
        json(200, {
          data: {
            sandboxes: {
              edges: [...sandboxes.values()].map((s) => ({
                node: { id: s.id, name: s.input.name ?? null, status: s.status },
              })),
            },
          },
        }),
    ],
    [
      /sandbox\(/,
      ({ id }) => {
        const s = sandboxes.get(id);
        return json(200, {
          data: { sandbox: s ? { id, status: s.status, failureReason: null } : null },
        });
      },
    ],
  ];

  const graphql = (headers: Record<string, string>, { query, variables }: any) => {
    const authorized = headers['project-access-token'] === VALID_TOKEN;
    if (/projectToken/.test(query)) {
      return authorized
        ? json(200, {
            data: { projectToken: { projectId: PROJECT_ID, environmentId: ENVIRONMENT_ID } },
          })
        : refused('Project Token not found');
    }
    const environmentId = variables.environmentId ?? variables.input?.environmentId;
    if (!authorized || environmentId !== ENVIRONMENT_ID) return refused('Not Authorized');
    const operation = operations.find(([pattern]) => pattern.test(query));
    return operation ? operation[1](variables) : refused('unsupported in fake');
  };

  const sessionView = (session: FakeSession) => {
    const left = waits.get(session.name) ?? 0;
    if (left > 0) {
      waits.set(session.name, left - 1);
      return json(202, { sessionName: session.name, running: true });
    }
    session.running = false;
    session.exitCode ??= outcome.exitCode;
    return json(200, {
      sessionName: session.name,
      running: false,
      exitCode: session.exitCode,
      stdout: 'ok',
      stderr: session.exitCode ? 'boom' : '',
      truncated: false,
      timedOut: false,
    });
  };

  const startCommand = (sandbox: FakeSandbox, body: any) => {
    const existing = sandbox.sessions.find((s) => s.name === body.sessionName);
    if (existing) {
      return existing.body.command === body.command
        ? sessionView(existing)
        : json(409, { error: 'idempotency_mismatch', message: 'another command' });
    }
    // Any command wakes a sleeping sandbox.
    sandbox.status = 'RUNNING';
    const session: FakeSession = {
      name: body.sessionName,
      body,
      running: true,
      exitCode: null,
      stdin: '',
    };
    sandbox.sessions.push(session);
    waits.set(session.name, outcome.waits);
    return body.wait ? sessionView(session) : json(202, { sessionName: session.name });
  };

  const gateway = (method: string, path: string, headers: Record<string, string>, body: any) => {
    const sandbox = sandboxes.get(headers.authorization?.replace('Bearer shell-', '') ?? '');
    if (!sandbox) return json(401, { error: 'unauthorized', message: 'invalid session token' });
    if (method === 'POST' && path === '/http/exec') return startCommand(sandbox, body);
    const [, name, stdin] = path.match(/^\/http\/exec\/([^/]+)(\/stdin)?$/) ?? [];
    const session = sandbox.sessions.find((s) => s.name === name);
    if (!session) return json(404, { error: 'not_found', message: `no session ${name}` });
    if (!stdin) return sessionView(session);
    session.stdin += body;
    return json(204, null);
  };

  const route = (url: URL, method: string, headers: Record<string, string>, body: any) => {
    if (url.origin === GATEWAY) return gateway(method, url.pathname, headers, body);
    if (url.pathname === '/graphql/v2') return graphql(headers, body);
    if (url.pathname !== '/api/v1/shell-sessions') return json(404, { error: 'no such route' });
    if (headers['project-access-token'] !== VALID_TOKEN)
      return json(401, { error: 'Authentication required' });
    const sandbox = sandboxes.get(body.instanceId);
    return sandbox && isLive(sandbox)
      ? json(200, { token: `shell-${sandbox.id}`, baseUrl: GATEWAY, expiresInSec: 300 })
      : json(404, { error: 'Sandbox not found' });
  };

  const parse = (raw: string) => {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  return {
    fetch: async (input, init = {}) => {
      const url = new URL(input);
      const method = init.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      const body = init.body ? parse(String(init.body)) : undefined;
      requests.push({ method, path: url.pathname, headers, body });
      const at = queued.findIndex(
        (q) => url.pathname.includes(q.path) || String(body?.query ?? '').includes(q.path),
      );
      if (at < 0) return route(url, method, headers, body);
      const [canned] = queued.splice(at, 1);
      // The request took effect, and only its answer was lost.
      if (canned.afterwards) route(url, method, headers, body);
      return canned.response();
    },
    requests,
    sandboxes,
    checkpoints,
    nextCommand: ({ waits: w = 0, exitCode = 0 }) => {
      outcome = { waits: w, exitCode };
    },
    respondOnce: (path, status, body, { headers, afterwards = false } = {}) =>
      queued.push({ path, response: () => json(status, body, headers), afterwards }),
  };
}
