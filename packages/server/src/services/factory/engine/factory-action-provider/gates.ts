/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * Implements `ActionProvider.requestApproval` for declared `approval` steps
 * in a factory flow (openspec factory-definition-and-measurement, tasks 4.3,
 * 4.4, 4.6). Opens an idempotent row in `factory_gate_answers`, waits until a
 * member settles it from the browser (or it times out / the run is stopped),
 * and returns the `ApprovalDecision`; the flow's compiler makes it the step's
 * output, `<step>.json.answer` (`approved` | `rejected`) and
 * `<step>.json.comment`, for later conditions. A rejection no later step
 * handles, or a gate nobody answered in time, parks the run for a person with
 * the gate's reason (the member's comment).
 */

import type { FactoryGateAnswer } from '@funny/shared/contracts/factory-gates';
import {
  encodeFactoryRunReason,
  gateOpenReason,
  gateRejectedReason,
  gateTimedOutReason,
} from '@funny/shared/contracts/factory-run-vocabulary';
import {
  ApprovalTimeoutError,
  type ApprovalDecision,
  type RequestApprovalOpts,
} from '@funny/workflows/compiler';

import { createFactoryGatesRepository, type FactoryGatesRepository } from '../../gates/index.js';
import type { ActionCore } from './core.js';

const DEFAULT_GATE_POLL_MS = 2_000;

function toDecision(gate: FactoryGateAnswer, timeoutMs: number | undefined): ApprovalDecision {
  if (gate.state === 'approved') {
    return { decision: 'approve', comment: gate.comment ?? undefined };
  }
  if (gate.state === 'timed_out') {
    throw new ApprovalTimeoutError(gate.stepId, timeoutMs ?? 0);
  }
  return { decision: 'reject', reason: gate.comment ?? '' };
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export interface ApprovalGateHandlerDeps {
  gates?: FactoryGatesRepository;
  getHeadSha?: () => Promise<string | null>;
  pollIntervalMs?: number;
  now?: () => number;
  /**
   * Write the run's reason while it stays in its step: the open gate's
   * (`gate`, so the board and the agent tools see what it waits for), then
   * null once the gate is answered.
   */
  note?: (failureReason: string | null) => Promise<void>;
  /**
   * Park the run for a person with this reason: a rejection no later step
   * handles, or a gate nobody answered in time. The flow then ends, and the
   * run keeps the reason (its settlement is `parked-by-step`).
   */
  park?: (failureReason: string) => Promise<void>;
}

export function createApprovalGateHandler(
  core: Pick<ActionCore, 'scope' | 'signal'>,
  deps: ApprovalGateHandlerDeps = {},
) {
  const gates = deps.gates ?? createFactoryGatesRepository();
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_GATE_POLL_MS;
  const now = deps.now ?? Date.now;

  async function waitUntilSettled(initial: FactoryGateAnswer): Promise<FactoryGateAnswer | null> {
    let gate = initial;
    while (gate.state === 'open') {
      if (core.signal.aborted) return null;
      await gates.expireDue(new Date(now()));
      const listed = await gates.listForRun(core.scope.runId);
      const latest = listed.isOk() ? listed.value.find((row) => row.id === gate.id) : undefined;
      if (latest && latest.state !== 'open') return latest;
      await sleepWithAbort(pollIntervalMs, core.signal);
    }
    return gate;
  }

  async function requestApproval(opts: RequestApprovalOpts): Promise<ApprovalDecision> {
    const headSha = deps.getHeadSha ? await deps.getHeadSha() : null;
    const expiresAt =
      opts.timeoutMs && opts.timeoutMs > 0 ? new Date(now() + opts.timeoutMs).toISOString() : null;

    const opened = await gates.open({
      runId: core.scope.runId,
      stepId: opts.gateId,
      // A loop back to the gate asks again: each visit is its own answer.
      visit: String(opts.visit ?? 1),
      message: opts.message,
      headSha,
      expiresAt,
    });
    if (opened.isErr()) return { decision: 'reject', reason: opened.error.message };

    const note = deps.note ?? (async () => {});
    const park = deps.park ?? (async () => {});
    if (opened.value.state === 'open') {
      await note(encodeFactoryRunReason(gateOpenReason(opts.gateId, opened.value.message)));
    }
    const settled = await waitUntilSettled(opened.value);
    if (!settled) {
      return { decision: 'reject', reason: 'Run stopped while awaiting gate approval' };
    }
    if (settled.state === 'timed_out') {
      await park(encodeFactoryRunReason(gateTimedOutReason(opts.gateId)));
      return toDecision(settled, opts.timeoutMs);
    }
    if (settled.state === 'rejected') {
      const routed = opts.rejectionRouted ? await opts.rejectionRouted(settled.comment) : false;
      if (!routed) {
        await park(encodeFactoryRunReason(gateRejectedReason(opts.gateId, settled.comment)));
        return toDecision(settled, opts.timeoutMs);
      }
    }
    await note(null);
    return toDecision(settled, opts.timeoutMs);
  }

  return { requestApproval };
}
