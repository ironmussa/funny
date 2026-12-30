import type { JsonObject } from '@funny/shared/json';
import type { ReactNode } from 'react';

import { ToolCallGroup, type ToolCallItem } from '@/components/ToolCallGroup';

import { AskQuestionCard } from './AskQuestionCard';
import { BashCard } from './BashCard';
import { CheckRunCard } from './check-cards';
import { EditFileCard } from './EditFileCard';
import { ExitPlanModeCard } from './ExitPlanModeCard';
import { JobCommandCard } from './JobCommandCard';
import { parseMcpToolName, type McpToolName } from './mcp-tool';
import { McpToolCard } from './McpToolCard';
import { PhoneRequestCard } from './PhoneRequestCard';
import { PlanCard } from './PlanCard';
import { ReadFileCard } from './ReadFileCard';
import { requestIdOf } from './request-output';
import { SecretRequestCard } from './SecretRequestCard';
import { SpawnRequestCard } from './SpawnRequestCard';
import { TaskCard } from './TaskCard';
import { ThinkCard } from './ThinkCard';
import { WorktreeMoveCard } from './WorktreeMoveCard';
import { WriteFileCard } from './WriteFileCard';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

interface Args {
  name: string;
  parsed: JsonObject;
  output?: string;
  /** The call is still in progress (`pendingToolCallIds`). */
  running?: boolean;
  author?: string;
  onRespond?: (answer: string) => void;
  hideLabel?: boolean;
  /** The call is a row of an open group. */
  inGroup?: boolean;
  planText?: string;
  childToolCalls?: any[];
  displayTime: string | null;
  /** ISO time the call was made, when known. */
  timestamp?: string;
  /** Forwarded to TaskCard for nested rendering; `hideLabel` is given only for a group's rows. */
  renderToolCall: (tc: ToolCallItem, hideLabel?: boolean) => ReactNode;
}

type CardRenderer = (args: Args) => ReactNode;

const renderCommand: CardRenderer = ({ parsed, output, running, hideLabel, displayTime }) => (
  <JobCommandCard
    parsed={parsed}
    output={output}
    running={running}
    hideLabel={hideLabel}
    displayTime={displayTime}
  />
);

const renderTask: CardRenderer = ({
  parsed,
  output,
  running,
  hideLabel,
  childToolCalls,
  displayTime,
  renderToolCall,
}) => (
  <TaskCard
    parsed={parsed}
    output={output}
    running={running}
    hideLabel={hideLabel}
    childToolCalls={childToolCalls}
    displayTime={displayTime}
    renderChild={(item) =>
      item.type === 'toolcall-group' ? (
        <ToolCallGroup
          key={`group-${item.name}-${item.calls.map((call) => call.id).join('-')}`}
          name={item.name}
          calls={item.calls}
          timestamp={item.calls[0]?.timestamp}
          renderCall={(call) => renderToolCall(call, call.name === item.name)}
        />
      ) : (
        renderToolCall(item.tc)
      )
    }
  />
);

const CARD_RENDERERS = new Map<string, CardRenderer>(
  Object.entries({
    Bash: ({ parsed, output, running, author, hideLabel, displayTime }) => (
      <BashCard
        parsed={parsed}
        output={output}
        running={running}
        author={author}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
    Command: renderCommand,
    // The card's name in threads from before it was renamed.
    Background: renderCommand,
    Read: ({ parsed, output, running, hideLabel, displayTime }) => (
      <ReadFileCard
        parsed={parsed}
        output={output}
        running={running}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
    Write: ({ parsed, running, hideLabel, displayTime }) => (
      <WriteFileCard
        parsed={parsed}
        running={running}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
    Edit: ({ parsed, running, hideLabel, displayTime }) => (
      <EditFileCard
        parsed={parsed}
        running={running}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
    AskUserQuestion: ({ parsed, output, onRespond, hideLabel, displayTime }) => (
      <AskQuestionCard
        parsed={parsed}
        onRespond={output ? undefined : onRespond}
        output={output}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
    Task: renderTask,
    Agent: renderTask,
    Think: ({ parsed, output, running, hideLabel, displayTime }) => (
      <ThinkCard
        parsed={parsed}
        output={output}
        running={running}
        hideLabel={hideLabel}
        displayTime={displayTime}
      />
    ),
  } satisfies Record<string, CardRenderer>),
);

/** The `funny` MCP tools with a card of their own, by tool name. */
const FUNNY_TOOL_CARDS = new Map<string, CardRenderer>([
  [
    'funny_run_checks',
    ({ parsed, output, running, timestamp, displayTime }) => (
      <CheckRunCard
        parsed={parsed}
        output={output}
        running={running}
        timestamp={timestamp}
        displayTime={displayTime}
      />
    ),
  ],
  [
    'funny_request_secret',
    ({ output, displayTime }) => <SecretRequestCard output={output} displayTime={displayTime} />,
  ],
  // The same request row, asking to delete: the card reads which one it is.
  [
    'funny_delete_secret',
    ({ output, displayTime }) => <SecretRequestCard output={output} displayTime={displayTime} />,
  ],
  [
    'funny_move_to_worktree',
    ({ output, displayTime }) => <WorktreeMoveCard output={output} displayTime={displayTime} />,
  ],
]);

/**
 * The card of a call that asked the user for a phone. One that got a phone at
 * once has nothing to answer, and shows as any other tool.
 */
function phoneRequestCard(tool: string, { parsed, output, displayTime }: Args): ReactNode | null {
  const requestId = tool === 'device_connect_phone' ? requestIdOf(output, 'phone_request') : null;
  if (!requestId) return null;
  return (
    <PhoneRequestCard
      requestId={requestId}
      reason={isString(parsed.reason) ? parsed.reason : undefined}
      displayTime={displayTime}
    />
  );
}

/** The card of a `funny_spawn_thread` call that waits for the user's approval; null for any other. */
function spawnRequestCard(tool: string, { output, displayTime }: Args): ReactNode | null {
  const requestId = tool === 'funny_spawn_thread' ? requestIdOf(output, 'thread_request') : null;
  return requestId ? <SpawnRequestCard requestId={requestId} displayTime={displayTime} /> : null;
}

/** The specialized card of an MCP call, or null when the generic one shows it. */
function ownMcpCard({ server, tool }: McpToolName, args: Args): ReactNode | null {
  if (server === 'funny_device') return phoneRequestCard(tool, args);
  if (server !== 'funny') return null;
  return FUNNY_TOOL_CARDS.get(tool)?.(args) ?? spawnRequestCard(tool, args);
}

/**
 * Routes a tool call to its specialized renderer. Returns `null` when the
 * tool name doesn't match any specialized card, so the caller falls back to
 * GenericToolCard.
 *
 * Extracted from ToolCallCard so the parent doesn't import every specialized
 * card directly (drops ~9 fan-out edges).
 */
export function dispatchToolCard(args: Args): ReactNode | null {
  const { name, parsed, output, running, onRespond, hideLabel, planText, displayTime } = args;
  const mcp = parseMcpToolName(name);
  const ownCard = mcp ? ownMcpCard(mcp, args) : null;
  if (ownCard) return ownCard;
  if (mcp)
    return (
      <McpToolCard
        mcp={mcp}
        parsed={parsed}
        output={output}
        running={running}
        hideLabel={hideLabel}
        inGroup={args.inGroup}
        displayTime={displayTime}
      />
    );

  if (name === 'ExitPlanMode')
    return (
      <ExitPlanModeCard
        plan={planText || (isString(parsed.plan) ? parsed.plan : undefined)}
        onRespond={output ? undefined : onRespond}
        output={output}
        displayTime={displayTime}
      />
    );
  if (isString(parsed.plan) && parsed.plan.length > 0)
    return (
      <PlanCard parsed={parsed} output={output} hideLabel={hideLabel} displayTime={displayTime} />
    );
  const render = CARD_RENDERERS.get(name);
  return render ? render(args) : null;
}
