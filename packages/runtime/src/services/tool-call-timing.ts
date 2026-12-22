/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: entity
 * @domain layer: domain
 *
 * How long each agent tool call takes, as the runner sees it: from the first
 * time a `tool_use` block arrives (by its id) to its `tool_result`. Built-in
 * tools (Bash, Read, Edit…) run inside the provider's process, so this is the
 * only place funny can time them. A tool that waits for the user (a question,
 * a plan, a confirmEdit approval) includes that wait; the `tool` attribute
 * tells them apart.
 */

import { recordHistogram } from '../lib/telemetry.js';

interface PendingToolCall {
  tool: string;
  startedAt: number;
}

/** Pending calls kept per thread; past this the oldest are forgotten (never timed). */
const MAX_PENDING_PER_THREAD = 500;

export class ToolCallTimer {
  private readonly pending = new Map<string, Map<string, PendingToolCall>>();

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly record: typeof recordHistogram = recordHistogram,
  ) {}

  /** A tool_use block was seen; only its first sight starts the clock. */
  started(threadId: string, toolUseId: string, tool: string): void {
    let calls = this.pending.get(threadId);
    if (!calls) this.pending.set(threadId, (calls = new Map()));
    if (calls.has(toolUseId)) return;
    calls.set(toolUseId, { tool, startedAt: this.now() });
    for (const key of calls.keys()) {
      if (calls.size <= MAX_PENDING_PER_THREAD) break;
      calls.delete(key);
    }
  }

  /** Its tool_result arrived: records `agent.tool_call.duration` once per call. */
  ended(threadId: string, toolUseId: string, isError: boolean): void {
    const calls = this.pending.get(threadId);
    const call = calls?.get(toolUseId);
    if (!calls || !call) return;
    calls.delete(toolUseId);
    if (calls.size === 0) this.pending.delete(threadId);
    this.record('agent.tool_call.duration', Math.max(0, this.now() - call.startedAt), {
      unit: 'ms',
      attributes: { tool: call.tool, outcome: isError ? 'error' : 'ok' },
    });
  }

  /** The run ended or the thread is dropped: its unanswered calls are not timed. */
  forget(threadId: string): void {
    this.pending.delete(threadId);
  }
}
