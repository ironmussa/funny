/**
 * The permission requests an ACP agent waits on (`session/request_permission`).
 *
 * The agent blocks its turn on each request until the client answers it, so
 * funny shows a structured permission card and sends the user's decision back
 * on the same live connection: the turn continues where it stopped, with no
 * restart and no new prompt. A request the client gives up on (stop, steer, a
 * follow-up) is answered `cancelled`, as ACP requires.
 */
import { randomUUID } from 'crypto';

import type { DebugLogger } from '../debug.js';
import type {
  ACPRequestPermissionRequest,
  ACPRequestPermissionResponse,
} from './generic-acp-helpers.js';
import type { ClaudeProcessOptions, PermissionDecision } from './types.js';

type PermissionRuleLookup = ClaudeProcessOptions['permissionRuleLookup'];

/** The agent's option id for each funny decision (absent when it offers none). */
export interface ACPPermissionOptions {
  /** The option that allows the call; the first option when none is labelled allow. */
  allow: string;
  allowAlways?: string;
  deny?: string;
}

interface PendingRequest {
  toolName: string;
  toolInput?: string;
  options: ACPPermissionOptions;
  resolve: (response: ACPRequestPermissionResponse) => void;
}

const CANCELLED: ACPRequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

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

export class ACPPermissionRequests {
  private readonly pending = new Map<string, PendingRequest>();

  /**
   * Register a request and wait for its decision. `showCard` receives the
   * request id the decision must name; it runs after the request is waiting,
   * so an answer can never arrive before it.
   */
  ask(
    request: Omit<PendingRequest, 'resolve'>,
    showCard: (requestId: string) => void,
  ): Promise<ACPRequestPermissionResponse> {
    const requestId = randomUUID();
    const decision = new Promise<ACPRequestPermissionResponse>((resolve) => {
      this.pending.set(requestId, { ...request, resolve });
    });
    showCard(requestId);
    return decision;
  }

  /** Answer one waiting request; false when it is no longer waiting. */
  respond(requestId: string, decision: PermissionDecision): boolean {
    const request = this.pending.get(requestId);
    if (!request) return false;
    this.pending.delete(requestId);
    request.resolve(responseFor(decision, request.options));
    return true;
  }

  get(requestId: string): { toolName: string; toolInput?: string } | undefined {
    const request = this.pending.get(requestId);
    return request ? { toolName: request.toolName, toolInput: request.toolInput } : undefined;
  }

  /** Answer every waiting request `cancelled`. */
  cancelAll(): void {
    for (const request of this.pending.values()) request.resolve(CANCELLED);
    this.pending.clear();
  }
}
