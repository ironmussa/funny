/**
 * @domain subdomain: Thread Management
 * @domain type: app-service
 * @domain layer: application
 *
 * A `!cmd` message: the runner runs it for the thread's owner, without the agent.
 */

import type { ImageAttachment } from '@funny/shared';

import * as tm from '../thread-manager.js';
import { wsBroker } from '../ws-broker.js';
import { ThreadServiceError } from './helpers.js';
import { executeShellEscape, formatShellEscapeOutput } from './shell-escape.js';

interface ShellEscapeParams {
  threadId: string;
  userId: string;
  content: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  images?: ImageAttachment[];
}

interface ShellEscapeThread {
  userId?: string | null;
  model?: string | null;
  permissionMode?: string | null;
}

/** Refuse an empty command, and anyone but the thread's owner. */
export function assertShellEscapeAllowed(
  params: ShellEscapeParams,
  thread: ShellEscapeThread,
  command: string,
): void {
  if (!command) {
    throw new ThreadServiceError('Shell escape requires a command after "!".', 400);
  }
  if (thread.userId && params.userId && thread.userId !== params.userId) {
    throw new ThreadServiceError('Only the thread owner can run shell escapes.', 403);
  }
}

/** Run the command in `cwd`; the conversation shows it as the user's message and a Bash call. */
export async function handleShellEscapeMessage(
  params: ShellEscapeParams,
  thread: ShellEscapeThread,
  cwd: string,
  command: string,
): Promise<{ ok: true; handledLocally: 'shell_escape' }> {
  const userMessageId = await tm.insertMessage({
    threadId: params.threadId,
    role: 'user',
    content: params.content,
    images: params.images?.length ? JSON.stringify(params.images) : null,
    model: params.model ?? thread.model ?? null,
    permissionMode: params.permissionMode ?? thread.permissionMode ?? null,
    effort: params.effort ?? null,
  });

  const assistantMessageId = await tm.insertMessage({
    threadId: params.threadId,
    role: 'assistant',
    content: '',
  });
  const toolInput = { command };
  const toolCallId = await tm.insertToolCall({
    messageId: assistantMessageId,
    name: 'Bash',
    input: JSON.stringify(toolInput),
    author: 'shell',
  });

  const result = await executeShellEscape(command, cwd);
  const output = formatShellEscapeOutput(result);
  await tm.updateToolCallOutput(toolCallId, output);

  const emitMessage = (data: { messageId: string; role: string; content: string }) => {
    const event = { type: 'agent:message' as const, threadId: params.threadId, data };
    if (thread.userId) wsBroker.emitToUser(thread.userId, event);
    else wsBroker.emit(event);
  };
  const emitTool = (
    event:
      | {
          type: 'agent:tool_call';
          data: {
            toolCallId: string;
            messageId: string;
            name: string;
            input: typeof toolInput;
            author: string;
          };
        }
      | { type: 'agent:tool_output'; data: { toolCallId: string; output: string } },
  ) => {
    const wsEvent = { ...event, threadId: params.threadId };
    if (thread.userId) wsBroker.emitToUser(thread.userId, wsEvent);
    else wsBroker.emit(wsEvent);
  };

  emitMessage({ messageId: userMessageId, role: 'user', content: params.content });
  emitTool({
    type: 'agent:tool_call',
    data: {
      toolCallId,
      messageId: assistantMessageId,
      name: 'Bash',
      input: toolInput,
      author: 'shell',
    },
  });
  emitTool({
    type: 'agent:tool_output',
    data: { toolCallId, output },
  });

  return { ok: true, handledLocally: 'shell_escape' };
}
