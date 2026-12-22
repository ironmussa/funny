/**
 * The tool calls of one agent that wait for the user, answered on the live
 * process. funny keeps one actionable card per thread, so the cards are shown
 * one at a time, in the order the agent asked: the next one appears once the
 * shown one is answered. A decision names one request, so it can only ever
 * reach the call whose tool and input the card showed.
 */
import { randomUUID } from 'crypto';

import type { PermissionDecision } from './types.js';

/** The tool and input a card shows. */
export interface AskedCall {
  toolName: string;
  toolInput?: string;
}

interface WaitingCall extends AskedCall {
  resolve: (decision: PermissionDecision | null) => void;
  showCard: (requestId: string) => void;
}

export class PermissionQueue {
  /** Waiting requests by request id, in the order they were asked. */
  private readonly pending = new Map<string, WaitingCall>();
  /** The request whose card is shown, or null. */
  private shown: string | null = null;

  /**
   * Register a call and wait for its decision; null when it was given up
   * (`cancelAll`, or `signal`). `showCard` receives the request id the decision
   * must name; it runs once the call is waiting and every earlier one is
   * answered, so an answer never arrives before it.
   */
  ask(
    call: AskedCall & { showCard: (requestId: string) => void },
    signal?: AbortSignal,
  ): Promise<PermissionDecision | null> {
    if (signal?.aborted) return Promise.resolve(null);
    const requestId = randomUUID();
    const decision = new Promise<PermissionDecision | null>((resolve) => {
      this.pending.set(requestId, { ...call, resolve });
    });
    signal?.addEventListener('abort', () => this.settle(requestId, null), { once: true });
    if (this.shown === null) this.show(requestId);
    return decision;
  }

  /** Answer the shown request; false when that request is not the one waiting on a card. */
  respond(requestId: string, decision: PermissionDecision): boolean {
    if (this.shown !== requestId) return false;
    return this.settle(requestId, decision);
  }

  get(requestId: string): AskedCall | undefined {
    const call = this.shown === requestId ? this.pending.get(requestId) : undefined;
    return call ? { toolName: call.toolName, toolInput: call.toolInput } : undefined;
  }

  /** Give up every waiting call. */
  cancelAll(): void {
    this.shown = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const call of waiting) call.resolve(null);
  }

  private settle(requestId: string, decision: PermissionDecision | null): boolean {
    const call = this.pending.get(requestId);
    if (!call) return false;
    this.pending.delete(requestId);
    call.resolve(decision);
    if (this.shown !== requestId) return true;
    this.shown = null;
    const next = this.pending.keys().next();
    if (!next.done) this.show(next.value);
    return true;
  }

  private show(requestId: string): void {
    this.shown = requestId;
    this.pending.get(requestId)?.showCard(requestId);
  }
}
