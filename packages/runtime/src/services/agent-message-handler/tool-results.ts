/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 * @domain emits: agent:tool_output, git:changed
 * @domain depends: AgentStateTracker, ThreadManager, ThreadEventBus
 */

import type { CLIMessage } from '@funny/core/agents';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { log } from '../../lib/logger.js';
import { endsDenial, mayBeDenial, readsLikeDenial } from '../permission-denial.js';
import { threadEventBus } from '../thread-event-bus.js';
import { UNTIL_ANSWERED, type MessageHandlerContext } from './context.js';
import {
  autoDenialReason,
  decodeUnicodeEscapes,
  isInteractiveTool,
  permissionSubject,
  resolveToolResultContent,
  type ToolInput,
} from './helpers.js';

/** A tool_result block of a user message, as the CLI protocol carries it. */
type ToolResultBlock = Extract<
  NonNullable<(CLIMessage & { type: 'user' })['message']['content']>[number],
  { type: 'tool_result' }
>;

/** What is known of the call a result belongs to: its stored row, or only its name. */
interface ToolCallInfo {
  name?: string;
  input?: string | null;
  output?: string | null;
}

/** One result of a call this thread recorded, with its text decoded. */
interface ToolResult {
  threadId: string;
  toolUseId: string;
  toolCallId: string;
  output: string;
  call: ToolCallInfo | undefined;
  /** Whether `call` is the stored row, so its input needs no other read. */
  rowRead: boolean;
}

const FILE_MODIFYING_TOOLS = new Set(['Write', 'Edit', 'Bash', 'NotebookEdit']);

/** Save the output and announce it, unless it is an interactive tool's automatic denial. */
async function saveOutput(ctx: MessageHandlerContext, result: ToolResult): Promise<void> {
  const { threadId, toolCallId, output, call } = result;
  const denialReason = autoDenialReason(
    call?.name,
    output,
    ctx.state.pendingUserInput.has(threadId),
    call?.output,
  );
  if (denialReason) {
    log.info(`Skipping auto-denial tool_result for ${call?.name}`, {
      ...(await ctx.threadCtx(threadId)),
      toolCallId,
      denialReason,
      autoDenialOutput: output.slice(0, 100),
    });
    return;
  }

  await ctx.threadManager.updateToolCallOutput(toolCallId, output, UNTIL_ANSWERED);
  await ctx.emitWS(threadId, 'agent:tool_output', { toolCallId, output });

  // The SDK processed the user's actual answer: the thread no longer waits for it.
  if (isInteractiveTool(call?.name)) {
    log.info(`${call?.name} tool_result received — clearing pendingUserInput`, {
      ...(await ctx.threadCtx(threadId)),
      toolCallId,
      wasPending: ctx.state.pendingUserInput.get(threadId) ?? 'none',
    });
    ctx.state.pendingUserInput.delete(threadId);
  }
}

/** Keep the denied call for the approval card shown when the turn ends. */
async function recordPermissionDenial(
  ctx: MessageHandlerContext,
  result: ToolResult,
  toolName: string,
  startedCalls: ReadonlySet<string>,
): Promise<void> {
  const { threadId, toolUseId, toolCallId, call, rowRead } = result;
  log.warn('Permission denied detected', { namespace: 'agent', threadId, tool: toolName });
  // Rare path: the input is only kept in the DB.
  const row = rowRead ? call : await ctx.threadManager.getToolCall(toolCallId);
  const parsed = row?.input ? parseStoredJson(z.unknown(), row.input, 'tool input') : null;
  const input: ToolInput = parsed?.ok ? parsed.value : undefined;
  ctx.state.pendingPermissionRequest.set(threadId, {
    ...permissionSubject(toolName, input),
    toolUseId,
    startedCalls,
  });
}

/**
 * A tool succeeded without permission denial. When that means the agent moved
 * on (`endsDenial`), clear the stale permission request to avoid a false WAIT
 * at result time.
 */
async function clearPermissionDenial(
  ctx: MessageHandlerContext,
  result: ToolResult,
): Promise<void> {
  const { threadId, toolUseId, call } = result;
  const pending = ctx.state.pendingPermissionRequest.get(threadId);
  if (!pending || !endsDenial(pending, toolUseId)) return;
  log.debug('Clearing stale pendingPermissionRequest after successful tool result', {
    ...(await ctx.threadCtx(threadId)),
    tool: call?.name ?? 'unknown',
    wasPermission: pending.toolName,
  });
  ctx.state.pendingPermissionRequest.delete(threadId);
}

/** Tell that the thread's checkout may have changed. */
async function announceGitChanged(
  ctx: MessageHandlerContext,
  threadId: string,
  toolName: string,
): Promise<void> {
  const thread = await ctx.threadManager.getThread(threadId);
  if (!thread) return;
  const project = await ctx.getProject(thread.projectId);
  threadEventBus.emit('git:changed', {
    threadId,
    projectId: thread.projectId,
    userId: thread.userId,
    worktreePath: thread.worktreePath ?? null,
    cwd: thread.worktreePath ?? project?.path ?? '',
    toolName,
  });
}

/** The result's call and decoded text; undefined for an unknown call or an empty result. */
async function readToolResult(
  ctx: MessageHandlerContext,
  threadId: string,
  seen: ReadonlyMap<string, string>,
  block: ToolResultBlock,
): Promise<ToolResult | undefined> {
  const toolUseId = block.tool_use_id;
  const toolCallId = seen.get(toolUseId);
  const knownName = toolCallId ? ctx.state.toolCallName(threadId, toolCallId) : undefined;
  const rawContent = resolveToolResultContent(threadId, knownName, block.content);
  if (!toolCallId || !rawContent) return undefined;
  const output = decodeUnicodeEscapes(rawContent);

  log.info(`tool_result: ${toolCallId}`, {
    ...(await ctx.threadCtx(threadId)),
    toolCallId,
    chars: String(output.length),
  });
  log.debug('tool_result output', {
    namespace: 'agent',
    threadId,
    toolCallId,
    output: output.slice(0, 500),
  });

  // The name recorded at insert covers the common case without a server round
  // trip. Interactive tools still read the row (they need to know whether the
  // user already answered), as does an unknown tool call (e.g. state lost
  // across a runner restart).
  const rowRead = !knownName || isInteractiveTool(knownName);
  const call: ToolCallInfo | undefined = rowRead
    ? await ctx.threadManager.getToolCall(toolCallId, UNTIL_ANSWERED)
    : { name: knownName };
  return { threadId, toolUseId, toolCallId, output, call, rowRead };
}

/** Handle one tool_result block; `seen` maps the thread's CLI tool_use ids to ours. */
export async function handleToolResultBlock(
  ctx: MessageHandlerContext,
  threadId: string,
  seen: ReadonlyMap<string, string>,
  block: ToolResultBlock,
): Promise<void> {
  if (!block.tool_use_id) return;
  ctx.state.toolCallTimer.ended(threadId, block.tool_use_id, block.is_error === true);
  const result = await readToolResult(ctx, threadId, seen, block);
  if (!result) return;

  await saveOutput(ctx, result);
  // The output is saved: a failure here must not lose the message's next ones.
  await followToolResult(ctx, result, seen, block).catch((err) => {
    log.warn('Failed to follow up a saved tool result', {
      namespace: 'agent',
      threadId,
      toolCallId: result.toolCallId,
      error: errorMessage(err),
    });
  });
}

/** What a saved result means for the thread: a permission denial, or a changed checkout. */
async function followToolResult(
  ctx: MessageHandlerContext,
  result: ToolResult,
  seen: ReadonlyMap<string, string>,
  block: ToolResultBlock,
): Promise<void> {
  const { threadId } = result;
  const toolName = result.call?.name;
  const permissionDenied =
    readsLikeDenial(result.output) &&
    mayBeDenial(await ctx.threadManager.getThread(threadId), block.is_error);
  if (permissionDenied) {
    if (toolName) await recordPermissionDenial(ctx, result, toolName, new Set(seen.keys()));
    return;
  }

  await clearPermissionDenial(ctx, result);
  if (toolName && FILE_MODIFYING_TOOLS.has(toolName)) {
    await announceGitChanged(ctx, threadId, toolName);
  }
}
