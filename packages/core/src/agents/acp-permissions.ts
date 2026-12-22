/**
 * The permission requests an ACP agent waits on (`session/request_permission`).
 *
 * The agent blocks its turn on each request until the client answers it, so
 * funny shows a structured permission card and sends the user's decision back
 * on the same live connection: the turn continues where it stopped, with no
 * restart and no new prompt. A request the client gives up on (stop, steer, a
 * follow-up) is answered `cancelled`, as ACP requires, and so is one whose
 * saved-rule lookup was still running when that happened.
 */
import type { DebugLogger } from '../debug.js';
import type {
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
} from './generic-acp-helpers.js';
import { PermissionQueue, type AskedCall } from './permission-queue.js';
import type { ClaudeProcessOptions, PermissionDecision } from './types.js';

type PermissionRuleLookup = ClaudeProcessOptions['permissionRuleLookup'];

/** The agent's option id for each funny decision (absent when it offers none). */
export interface ACPPermissionOptions {
  /** The option that allows the call; the first option when none is labelled allow. */
  allow: string;
  allowAlways?: string;
  deny?: string;
}

/** The answer to a request the client gave up on. */
export const CANCELLED: ACPRequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

export function selectOption(optionId: string): ACPRequestPermissionResponse {
  return { outcome: { outcome: 'selected', optionId } };
}

/** Read the agent's allow / always / deny option ids from a request. */
export function readPermissionOptions(
  options: ACPRequestPermissionRequest['options'],
): ACPPermissionOptions {
  const find = (kind: string) => options.find((opt) => opt.kind === kind)?.optionId;
  return {
    allow: find('allow_once') ?? find('allow_always') ?? options[0]?.optionId ?? '',
    allowAlways: find('allow_always'),
    deny: find('reject_once') ?? find('reject_always'),
  };
}

/** The response that carries one decision, or `cancelled` when the agent has no matching option. */
function responseFor(
  decision: PermissionDecision,
  options: ACPPermissionOptions,
): ACPRequestPermissionResponse {
  const optionIds: Record<PermissionDecision, string | undefined> = {
    allow_once: options.allow,
    allow_always: options.allowAlways ?? options.allow,
    deny: options.deny,
  };
  const optionId = optionIds[decision];
  return optionId ? selectOption(optionId) : CANCELLED;
}

/** The decision of a saved permission rule for a call, or null when none matches. */
export async function lookupSavedRule(
  lookup: PermissionRuleLookup | undefined,
  call: { toolName: string; toolInput?: string },
  dlog: DebugLogger,
): Promise<'allow' | 'deny' | null> {
  if (!lookup) return null;
  try {
    const match = await lookup(call);
    if (match?.decision === 'allow' || match?.decision === 'deny') {
      dlog.info('requestPermission answered by a saved rule', {
        toolName: call.toolName,
        decision: match.decision,
      });
      return match.decision;
    }
  } catch (err) {
    dlog.warn('permissionRuleLookup threw — falling through', {
      toolName: call.toolName,
      error: String(err).slice(0, 200),
    });
  }
  return null;
}

/**
 * The requests one agent waits on ({@link PermissionQueue}), answered with the
 * option id the agent offered for each decision.
 */
export class ACPPermissionRequests {
  private readonly queue = new PermissionQueue();
  /** Bumped by {@link cancelAll}; a request asked under an older value is stale. */
  private generation = 0;

  /**
   * A token to take before deciding a request (a saved-rule lookup may wait):
   * {@link ask} cancels the request if a cancellation came in between.
   */
  token(): number {
    return this.generation;
  }

  /** True when a cancellation came in after `token` was taken. */
  isStale(token: number): boolean {
    return token !== this.generation;
  }

  /** Register a request and wait for its answer; see {@link PermissionQueue.ask}. */
  async ask(
    token: number,
    request: AskedCall & {
      options: ACPPermissionOptions;
      showCard: (requestId: string) => void;
    },
  ): Promise<ACPRequestPermissionResponse> {
    if (this.isStale(token)) return CANCELLED;
    const { options, ...call } = request;
    const decision = await this.queue.ask(call);
    return decision === null ? CANCELLED : responseFor(decision, options);
  }

  /** Answer the shown request; false when that request is not the one waiting on a card. */
  respond(requestId: string, decision: PermissionDecision): boolean {
    return this.queue.respond(requestId, decision);
  }

  get(requestId: string): AskedCall | undefined {
    return this.queue.get(requestId);
  }

  /** Answer every waiting request `cancelled`, and make requests being decided stale. */
  cancelAll(): void {
    this.generation++;
    this.queue.cancelAll();
  }
}
