import type {
  SDKAPIRetryMessage,
  SDKMessage,
  SDKPartialAssistantMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentActivityPhase, WSAgentActivityData } from '@funny/shared';

import type { CLIActivityMessage } from './types.js';

/** How often a growing block's size is sent, at most. */
const ACTIVITY_INTERVAL_MS = 1000;

type StreamEvent = SDKPartialAssistantMessage['event'];
type BlockStart = Extract<StreamEvent, { type: 'content_block_start' }>['content_block'];
type BlockDelta = Extract<StreamEvent, { type: 'content_block_delta' }>['delta'];

interface OpenBlock {
  phase: AgentActivityPhase;
  toolName?: string;
  chars: number;
}

/** The block the model starts, when it is one the thread names. */
function openBlock(block: BlockStart): OpenBlock | null {
  switch (block.type) {
    case 'text':
      return { phase: 'text', chars: 0 };
    case 'thinking':
    case 'redacted_thinking':
      return { phase: 'thinking', chars: 0 };
    case 'tool_use':
    case 'server_tool_use':
    case 'mcp_tool_use':
      return { phase: 'tool_input', toolName: block.name, chars: 0 };
    default:
      return null;
  }
}

/** The characters a delta adds to its block (signatures and citations add none). */
function deltaChars(delta: BlockDelta): number {
  switch (delta.type) {
    case 'text_delta':
      return delta.text.length;
    case 'thinking_delta':
      return delta.thinking.length;
    case 'input_json_delta':
      return delta.partial_json.length;
    default:
      return 0;
  }
}

function isApiRetry(msg: SDKMessage): msg is SDKAPIRetryMessage {
  return msg.type === 'system' && msg.subtype === 'api_retry';
}

/**
 * Turns the Claude SDK's partial messages (one per token, with
 * `includePartialMessages`) and API retries into what the agent is producing
 * now, few enough to send to the browser: a block's start is sent at once,
 * its growth at most once per `intervalMs`, and a retry at once. Only the main
 * agent's blocks: a sub-agent's would interleave with them. Nothing is sent on
 * a timer, so nothing arrives after the message that ends the block.
 */
export function createActivityTracker(
  now: () => number = Date.now,
  intervalMs: number = ACTIVITY_INTERVAL_MS,
) {
  let block: OpenBlock | null = null;
  let lastSentAt = Number.NEGATIVE_INFINITY;

  const send = (activity: WSAgentActivityData): CLIActivityMessage => {
    lastSentAt = now();
    return { type: 'activity', activity };
  };
  const sendBlock = (open: OpenBlock): CLIActivityMessage =>
    send(
      open.toolName
        ? { phase: open.phase, toolName: open.toolName, chars: open.chars }
        : { phase: open.phase, chars: open.chars },
    );

  const streamEvent = (event: StreamEvent): CLIActivityMessage | null => {
    switch (event.type) {
      case 'content_block_start':
        block = openBlock(event.content_block);
        return block ? sendBlock(block) : null;
      case 'content_block_delta':
        if (!block) return null;
        block.chars += deltaChars(event.delta);
        return now() - lastSentAt >= intervalMs ? sendBlock(block) : null;
      case 'content_block_stop':
      case 'message_stop':
        block = null;
        return null;
      default:
        return null;
    }
  };

  const apiRetry = (msg: SDKAPIRetryMessage): CLIActivityMessage => {
    block = null;
    const activity: WSAgentActivityData = {
      phase: 'retrying',
      attempt: msg.attempt,
      maxRetries: msg.max_retries,
      retryDelayMs: msg.retry_delay_ms,
    };
    if (msg.error_status !== null) activity.errorStatus = msg.error_status;
    return send(activity);
  };

  return {
    /** One SDK message; returns the activity to send, or null. */
    next(msg: SDKMessage): CLIActivityMessage | null {
      if (msg.type === 'stream_event') {
        return msg.parent_tool_use_id === null ? streamEvent(msg.event) : null;
      }
      return isApiRetry(msg) ? apiRetry(msg) : null;
    },
  };
}
