/**
 * Typed fixtures and test doubles for the server service tests
 * (`__tests__/services/**`), so the tests do not need type assertions.
 */
import { readFileSync, readdirSync } from 'node:fs';

import type { WSEvent } from '@funny/shared';
import type { FactorySpec } from '@funny/shared/contracts/factory';
import type { StartAgentPayload } from '@funny/shared/runner-protocol';
import { SANDBOX_STATES, type SandboxState } from '@funny/shared/sandbox-machine';
import { err, ok, type Result } from 'neverthrow';
import type { Server as SocketIOServer } from 'socket.io';

import type { FactoryFlowRunsDeps } from '../../services/factory/engine/factory-flow-runs.js';
import type { RunnerRequest } from '../../services/runner-ports.js';
import type {
  RunnerPorts,
  StartThreadError,
  StartedThread,
} from '../../services/runner-thread-launcher.js';
import type { ThreadSandboxRow } from '../../services/thread-sandboxes/thread-sandbox-store.js';
import { FakeRunnerRequestPort } from './runner-port-fakes.js';

/**
 * `value`, checked to be an instance of `type` (instead of a cast to it).
 * Throws when it is not, so a wrong guess fails the test.
 */
export function expectInstance<V, T>(value: V, type: abstract new (...args: never[]) => T): V & T {
  if (!(value instanceof type)) {
    throw new Error(`expected an instance of ${type.name}`);
  }
  return value;
}

// ── Thread launcher doubles ─────────────────────────────────────

/** What a launcher answers. */
export type LaunchResult = Result<StartedThread, StartThreadError>;

/** A successful launch of thread `threadId` on runner `runnerId`. */
export function launchedThread(threadId: string, runnerId = 'r1'): LaunchResult {
  return ok({ thread: { id: threadId }, threadId, runnerId });
}

/** A launch refused because the owner's runner is offline. */
export function runnerOffline(message: string): LaunchResult {
  return err({ kind: 'runner-unavailable', status: 502, message });
}

/** Runner ports for code whose launcher is faked: no request ever reaches them. */
export function unusedRunnerPorts(): RunnerPorts {
  return { requests: new FakeRunnerRequestPort() };
}

// ── fetch ───────────────────────────────────────────────────────

/** A fake `fetch` answering every request with `handler(url, init)`. */
export function fakeFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return Object.assign(
    async (input: string | URL | Request, init?: RequestInit) =>
      handler(input instanceof Request ? input.url : String(input), init),
    { preconnect: fetch.preconnect },
  );
}

// ── Thread sandboxes ────────────────────────────────────────────

/** A stored sandbox state, checked against the machine's states. */
export function sandboxStateOf(value: string): SandboxState {
  const state = SANDBOX_STATES.find((candidate) => candidate === value);
  if (!state) throw new Error(`not a sandbox state: ${value}`);
  return state;
}

/** A `thread_sandboxes` row with a default for every column. */
export function buildThreadSandboxRow(overrides: Partial<ThreadSandboxRow> = {}): ThreadSandboxRow {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    threadId: 't-1',
    userId: 'user-1',
    connectionId: 'conn-1',
    provider: 'fake',
    sandboxId: null,
    runnerId: null,
    sizeId: 'default',
    variant: 'base',
    repoUrl: null,
    llmTokenHash: null,
    runnerLink: null,
    state: 'running',
    error: null,
    generation: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

/** `value`, which the test expects to be there (a row, a call); throws when it is not. */
export function present<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`expected ${what}`);
  return value;
}

// ── Runner tasks ────────────────────────────────────────────────

/** A `start_agent` runner task payload with a default for every required field. */
export function buildStartAgentPayload(
  overrides: Partial<StartAgentPayload> = {},
): StartAgentPayload {
  return {
    type: 'start_agent',
    prompt: 'Do the task',
    cwd: '/tmp/repo',
    model: 'sonnet',
    provider: 'claude',
    permissionMode: 'autoEdit',
    ...overrides,
  };
}

/** A runner request body as text (the tests send JSON strings). */
export function bodyText(body: RunnerRequest['body']): string {
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body == null || typeof body === 'string') return body ?? '';
  throw new Error('bodyText reads a buffered body; this one is a stream');
}

// ── Socket.IO ───────────────────────────────────────────────────

/** The parts of a Socket.IO namespace the browser event tests fake. */
export interface FakeNamespace {
  readonly sockets: { readonly size: number };
  readonly adapter: { readonly rooms: ReadonlyMap<string, ReadonlySet<unknown>> };
  readonly emit?: (event: string) => void;
  readonly to?: (room: string) => { emit: (event: string) => void };
}

/** A Socket.IO server whose every namespace is `namespace`. */
export function serverWithNamespace(namespace: FakeNamespace): SocketIOServer {
  // SAFETY: the browser event sink and `setIO` only call `io.of(name)` and read the
  // members each test's namespace provides (sockets, adapter.rooms, emit, to).
  return { of: () => namespace } as any;
}

// ── Runner events ───────────────────────────────────────────────

/**
 * A runner event of `type` carrying a marker `data` the test recognises,
 * not a real payload of that type.
 */
export function markerEvent(
  type: WSEvent['type'],
  threadId: string,
  data: Record<string, string>,
): WSEvent {
  // SAFETY: the gRPC transport and the server's event relay pass `data` through
  // without reading it for these event types; the tests assert it arrives unchanged.
  return { type, threadId, data } as any;
}

/**
 * The read-only agents of the fakes: a triage thread (`tri-N`) says the issue
 * is ready, a reviewer's thread (`rev-N`) passes the fakes' head commit
 * (`sha-head`); any other thread says what is stored for it.
 */
export async function passingReview(threadId: string): Promise<string | null> {
  // A triage agent's thread (`tri-N`): the issue is ready, with a contract and no paths.
  if (threadId.startsWith('tri-')) {
    const ready = { decision: 'ready', contract: { acceptanceCriteria: ['It works'] } };
    return ['```json', JSON.stringify(ready), '```'].join('\n');
  }
  if (threadId.startsWith('rev-')) {
    // The issue's own problem and the contract's one criterion (openspec factory-acceptance-evidence).
    const criteria = ['C0', 'C1'].map((id) => ({
      id,
      status: 'met',
      evidence: { kind: 'code', path: 'src/index.ts', line: 1 },
    }));
    const passed = { sha: 'sha-head', verdict: 'pass', criteria };
    return ['```json', JSON.stringify(passed), '```'].join('\n');
  }
  // Imported here: this module is loaded by tests that never open a database.
  const { lastThreadMessage } =
    await import('../../services/factory/engine/factory-thread-waits.js');
  return lastThreadMessage(threadId);
}

/** A runner proof service whose every regression proof passes at once. */
export const passingProof: NonNullable<FactoryFlowRunsDeps['proof']> = () => ({
  startProof: async () => ok({ proofId: 'proof-1', state: 'done' }),
  pollProof: async () =>
    ok({
      state: 'done',
      result: {
        verdict: 'pass',
        headSha: 'sha-head',
        files: [],
        commands: [],
        baseSha: 'abc',
        outputTail: '',
      },
    }),
});

/** A runner whose factory steps find the branch already has its base (`integrate` is a no-op). */
export const upToDateSteps: NonNullable<FactoryFlowRunsDeps['steps']> = () => ({
  startStep: async () => ok({ stepId: 'step-1', state: 'running' }),
  pollStep: async () =>
    ok({
      state: 'done',
      result: {
        kind: 'integrate',
        outcome: 'up-to-date',
        headBefore: 'sha-head',
        headAfter: 'sha-head',
        resolvedPaths: [],
        regeneratedPaths: [],
        conflictedPaths: [],
        baseDiff: '',
        weave: false,
        message: 'The branch already contains its base.',
      },
    }),
  pollMs: 1,
});

/**
 * The built-in `issue-to-merge` flow as a repository copy with one proof rule,
 * so it is proof-ready and its merge step may merge (the built-in has no rules).
 */
export function proofReadyFlowFiles(): Record<string, string> {
  const builtIn = readFileSync(
    new URL('../../../../workflows/defaults/issue-to-merge.yaml', import.meta.url),
    'utf8',
  );
  const withRule = builtIn.replace(
    '    regression_proof:\n',
    "    regression_proof:\n      rules:\n        - globs: ['**/*.test.ts']\n          command: 'bun test {{files}}'\n",
  );
  if (withRule === builtIn) throw new Error('issue-to-merge.yaml has no regression_proof step');
  return { '.funny/workflows/issue-to-merge.yaml': withRule, ...builtInPromptFiles() };
}

/** The built-in prompt files, as a repository holds them next to its flows. */
function builtInPromptFiles(): Record<string, string> {
  const dir = new URL('../../../../workflows/defaults/prompts/', import.meta.url);
  return Object.fromEntries(
    readdirSync(dir).map((name) => [
      `.funny/workflows/prompts/${name}`,
      readFileSync(new URL(name, dir), 'utf8'),
    ]),
  );
}

/**
 * A spec draft in the `to-spec` template (openspec factory-spec-node): a
 * logout button. `overrides` replace whole fields.
 */
export function buildFactorySpec(overrides: Partial<FactorySpec> = {}): FactorySpec {
  return {
    problem: 'A user on a shared computer cannot end their session.',
    solution: 'The user menu offers Log out, which ends the session.',
    userStories: [
      {
        actor: 'signed-in user',
        feature: 'to log out from the user menu',
        benefit: 'nobody else uses my session on a shared computer',
      },
    ],
    decisions: [{ question: 'Where does it live?', answer: 'In the user menu' }],
    implementation: ['The session store gains an end-session operation'],
    testing: {
      seams: ['The user menu component test'],
      modules: ['user menu'],
      priorArt: ['The existing user menu tests'],
    },
    outOfScope: ['Single sign-out'],
    notes: [],
    validation: ['Log out ends the session'],
    contract: { acceptanceCriteria: ['A user can log out'], likelyPaths: [], riskHints: [] },
    ...overrides,
  };
}
