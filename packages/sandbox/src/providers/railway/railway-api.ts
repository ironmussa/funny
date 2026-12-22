/**
 * Transport of the Railway Sandboxes adapter: the GraphQL API of a project
 * token's environment, the HTTP gateway that runs commands in one sandbox, and
 * the mapping of Railway's errors onto `SandboxError`.
 */

import { randomUUID } from 'node:crypto';

import { errAsync, okAsync, type ResultAsync } from 'neverthrow';

import type { ExecResult, SandboxError, SandboxHandle } from '../../contract.js';
import {
  createJsonApi,
  createPoller,
  credentialErrorRule,
  execResultFrom,
  execTimeoutSeconds,
  mapByRules,
  transientErrorRules,
  type ErrorRule,
  type Fetch,
} from '../shared/json-api.js';

const DEFAULT_BASE_URL = 'https://backboard.railway.com';
/** The gateway's cap on one `wait` request. */
const EXEC_WAIT_MS = 60_000;
/** A command first waits for its sandbox to boot, outside its own timeout. */
const EXEC_BOOT_GRACE_MS = 2 * 60_000;
export const MAX_EXEC_SECONDS = 1_800;
const MAX_OUTPUT_BYTES = 1_048_576;
const MAX_SESSION_PAGES = 10;

interface RailwayErrorContext {
  status: number;
  code: string;
  message: string;
  retryAfterMs: () => number | undefined;
}

/**
 * Railway answers three error shapes: GraphQL `{ errors: [{ message }] }` (often
 * with HTTP 200), the REST API's `{ error: message }`, and the gateway's
 * `{ error: code, message }`.
 */
function errorContext(res: Response, body: any): RailwayErrorContext {
  const graphql = body?.errors?.[0]?.message;
  const gateway = body?.message;
  return {
    status: res.status,
    code: gateway ? String(body?.error ?? '') : '',
    message: String(graphql ?? gateway ?? body?.error ?? `Railway API ${res.status}`),
    retryAfterMs: () => {
      const seconds = Number(res.headers.get('retry-after') ?? NaN);
      return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
    },
  };
}

const says = (pattern: RegExp) => (e: RailwayErrorContext) => pattern.test(e.message);

/**
 * Ordered rules: the first match wins. GraphQL errors carry no useful code
 * (`INTERNAL_SERVER_ERROR` even for a bad token), so their text decides.
 */
const RAILWAY_ERROR_RULES: ErrorRule<RailwayErrorContext>[] = [
  {
    when: says(/^project token not found|not authorized|authentication required/i),
    map: (e) => ({
      kind: 'auth',
      message: `${e.message} (use a Railway project token: project > Settings > Tokens)`,
    }),
  },
  // A sandbox that is gone, or not up yet (asleep and waking), is refused as if by access.
  {
    when: says(/(sandbox|container) is not running/i),
    map: (e) => ({
      kind: /destroy/i.test(e.message) ? 'not-found' : 'unavailable',
      message: e.message.trim(),
    }),
  },
  credentialErrorRule<RailwayErrorContext>(),
  ...transientErrorRules<RailwayErrorContext>(() => true),
  // The gateway's 404 is a command session, not the sandbox.
  {
    when: (e) => e.code !== '',
    map: (e) => ({
      kind: e.code === 'unsupported_by_sandbox' ? 'unsupported' : 'provider',
      message: `${e.code}: ${e.message}`,
    }),
  },
  {
    when: says(/(checkpoint|template).*not found/i),
    map: (e) => ({ kind: 'template-missing', message: e.message }),
  },
  {
    when: (e) => e.status === 404 || /not found/i.test(e.message),
    map: (e) => ({ kind: 'not-found', message: e.message }),
  },
  { when: says(/too many/i), map: (e) => ({ kind: 'quota', message: e.message }) },
];

const mapRailwayError = (res: Response, body: any) =>
  mapByRules(RAILWAY_ERROR_RULES, errorContext(res, body));

export interface SandboxSession {
  name: string;
  runState: { running: boolean; exitCode: number | null };
}

/** `sandboxCreate`'s input; `environmentId` is the token's. */
export interface SandboxCreateInput {
  environmentId: string;
  networkIsolation: 'ISOLATED';
  name?: string;
  template?: { name: string };
  region?: string;
  resources?: { cpu: number; memoryGB: number };
  variables?: { readonly [name: string]: string };
  destroyAfterIdleMinutes: number;
  sleepAfterIdleMinutes?: number;
}

interface GraphqlVariables {
  readonly [name: string]: string | SandboxCreateInput | undefined;
}

export interface RailwayProviderOptions {
  /** Override for tests; never exposed in user-supplied connection config. */
  apiBaseUrl?: string;
  fetch?: Fetch;
  /** Injected wait for deterministic tests. */
  sleep?: (ms: number) => PromiseLike<void>;
  pollMs?: number;
  readyTimeoutMs?: number;
  checkpointTimeoutMs?: number;
  /** Per-request cap, so a hung Railway call cannot block an operation forever. */
  requestTimeoutMs?: number;
}

export function createRailwayApi(
  projectToken: string,
  options: RailwayProviderOptions & { apiBaseUrl?: string } = {},
) {
  const http = {
    label: 'Railway',
    fetch: options.fetch,
    requestTimeoutMs: options.requestTimeoutMs,
    mapError: mapRailwayError,
  };
  const { call, requestTimeoutMs } = createJsonApi({
    ...http,
    baseUrl: options.apiBaseUrl ?? DEFAULT_BASE_URL,
    authHeaders: { 'Project-Access-Token': projectToken },
  });
  const poll = createPoller(options.pollMs ?? 3_000, options.sleep);

  const graphql = (query: string, variables: GraphqlVariables = {}, timeoutMs?: number) =>
    call('POST', '/graphql/v2', { body: { query, variables }, timeoutMs }).andThen((body) =>
      body?.errors?.length || !body?.data
        ? errAsync<any, SandboxError>(mapRailwayError(new Response(), body))
        : okAsync<any, SandboxError>(body.data),
    );

  let scope: { projectId: string; environmentId: string } | undefined;
  /** The project and environment a project token belongs to, asked once. */
  const tokenScope = () =>
    scope
      ? okAsync<typeof scope, SandboxError>(scope)
      : graphql('query { projectToken { projectId environmentId } }').map((data) => {
          const found = {
            projectId: String(data.projectToken.projectId),
            environmentId: String(data.projectToken.environmentId),
          };
          scope = found;
          return found;
        });

  /** A GraphQL call about the token's environment (`$environmentId`). */
  const inEnvironment = (query: string, variables: GraphqlVariables = {}, timeoutMs?: number) =>
    tokenScope().andThen(({ environmentId }) =>
      graphql(query, { environmentId, ...variables }, timeoutMs),
    );

  /** Every command session of a sandbox; none when its runtime cannot list them. */
  const listSessions = (
    handle: SandboxHandle,
    after?: string,
    page = 1,
  ): ResultAsync<SandboxSession[], SandboxError> =>
    inEnvironment(
      `query($environmentId: String!, $id: String!, $after: String) {
        sandboxSessions(environmentId: $environmentId, id: $id, after: $after) {
          edges { node { name runState { running exitCode } } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { id: handle.sandboxId, after },
    ).andThen(({ sandboxSessions }) => {
      const sessions: SandboxSession[] = (sandboxSessions?.edges ?? []).map((e: any) => e.node);
      return sandboxSessions?.pageInfo?.hasNextPage && page < MAX_SESSION_PAGES
        ? listSessions(handle, sandboxSessions.pageInfo.endCursor, page + 1).map((rest) => [
            ...sessions,
            ...rest,
          ])
        : okAsync<SandboxSession[], SandboxError>(sessions);
    });

  /** The command gateway of one sandbox, with a fresh token (they last 5 minutes). */
  const gateway = (handle: SandboxHandle) =>
    tokenScope()
      .andThen(({ environmentId }) =>
        call('POST', '/api/v1/shell-sessions', {
          body: { environmentId, instanceId: handle.sandboxId, kind: 'sandbox', scope: 'shell' },
        }),
      )
      .map((session) =>
        createJsonApi({
          ...http,
          baseUrl: String(session.baseUrl),
          authHeaders: { Authorization: `Bearer ${session.token}` },
        }),
      );

  const run = (
    handle: SandboxHandle,
    command: string,
    sessionName: string,
    timeoutMs?: number,
  ): ResultAsync<ExecResult, SandboxError> => {
    const timeoutSec = execTimeoutSeconds(timeoutMs, MAX_EXEC_SECONDS);
    const body = {
      command,
      sessionName,
      wait: true,
      timeoutSec,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    };
    return poll('command', timeoutSec * 1000 + EXEC_BOOT_GRACE_MS, () =>
      gateway(handle)
        .andThen((api) =>
          api.call('POST', '/http/exec', { body, timeoutMs: EXEC_WAIT_MS + requestTimeoutMs }),
        )
        .map((result) => (result?.running === true ? null : execResultFrom(result))),
    );
  };

  /** Start a command and leave it running; `timeoutSec` bounds it. */
  const startCommand = (
    handle: SandboxHandle,
    command: string,
    sessionName: string,
    timeoutSec: number,
  ): ResultAsync<void, SandboxError> =>
    poll('command start', requestTimeoutMs * 3, () =>
      gateway(handle)
        .andThen((api) =>
          api.call('POST', '/http/exec', {
            body: { command, sessionName, timeoutSec },
            timeoutMs: requestTimeoutMs,
          }),
        )
        .map(() => true),
    ).map(() => undefined);

  /** Over stdin: Railway lists the text of every command in the sandbox's sessions. */
  const writeFile = (handle: SandboxHandle, path: string, content: string) => {
    const session = `funny-write-${randomUUID()}`;
    const command = `umask 077 && cat > '${path.replace(/'/g, `'\\''`)}'`;
    const timeoutMs = EXEC_WAIT_MS + requestTimeoutMs;
    return gateway(handle).andThen((api) =>
      api
        .call('POST', '/http/exec', {
          body: { command, sessionName: session, stdin: true, timeoutSec: 60 },
          timeoutMs,
        })
        .andThen(() =>
          api.call('POST', `/http/exec/${session}/stdin?close=true`, { rawBody: content }),
        )
        .andThen(() => api.call('GET', `/http/exec/${session}?wait=true`, { timeoutMs }))
        .andThen((result) =>
          result?.exitCode === 0
            ? okAsync<void, SandboxError>(undefined)
            : errAsync<void, SandboxError>({
                kind: 'provider',
                message: `writing ${path} failed (exit ${result?.exitCode ?? 'unknown'})`,
              }),
        ),
    );
  };

  return { graphql, inEnvironment, tokenScope, listSessions, run, startCommand, writeFile, poll };
}
