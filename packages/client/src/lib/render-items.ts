import { isRunnerAgentEventType, isRunnerPromptAuthor, type ThreadEvent } from '@funny/shared';

import type { CompactionEvent } from '@/stores/thread-store';

import { foldCommandJobCards } from './command-job-cards';
import {
  factoryCardKey,
  isTrailingFactoryCard,
  type FactoryTimelineCard,
} from './factory-timeline';
import { isGitTimelineEventType } from './git-timeline-events';
import { parseThreadEventData } from './thread-event-data';
import {
  buildTodoSnapshots,
  collectTodoToolCalls,
  isTaskListToolName,
  isTodoListToolName,
} from './todo-snapshots';

export type ToolItem =
  | { type: 'toolcall'; tc: any }
  | { type: 'toolcall-group'; name: string; calls: any[] };

/**
 * Tool calls that should never be grouped (interactive / need per-item tracking).
 * A group starts collapsed, so a card the user must answer (a secret request, a
 * thread to approve on another runner) would be hidden inside it.
 */
const NO_GROUP = new Set([
  'AskUserQuestion',
  'ExitPlanMode',
  'mcp__funny__funny_request_secret',
  'mcp__funny__funny_delete_secret',
  'mcp__funny__funny_spawn_thread',
  'mcp__funny_browser__browser_request_takeover',
  'mcp__funny_device__device_connect_phone',
]);

/**
 * Tools used by turns (read the page, act, read it again; look at a run, retry it),
 * so calls of one family group whatever the action. A group of mixed actions has the
 * family's `name`; its tools start with `prefix`.
 */
const GROUPED_FAMILIES = [
  { name: 'mcp__funny_browser', prefix: 'mcp__funny_browser__' },
  { name: 'mcp__funny_desktop', prefix: 'mcp__funny_desktop__' },
  { name: 'mcp__funny_device', prefix: 'mcp__funny_device__' },
  // Reads as a tool name of the `funny` server, so its title is "Funny · Factory".
  { name: 'mcp__funny__funny_factory', prefix: 'mcp__funny__funny_factory_' },
];

/** The name of the group two consecutive calls share; null when they do not group. */
function sharedGroupName(groupName: string, toolName: string): string | null {
  if (NO_GROUP.has(groupName) || NO_GROUP.has(toolName)) return null;
  if (groupName === toolName) return groupName;
  const family = GROUPED_FAMILIES.find(({ prefix }) => toolName.startsWith(prefix));
  if (!family) return null;
  return groupName === family.name || groupName.startsWith(family.prefix) ? family.name : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/**
 * Group consecutive calls of one tool, or of one of `GROUPED_FAMILIES`, into
 * toolcall-group items.
 */
export function groupConsecutiveToolCalls(items: { tc: any }[]): ToolItem[] {
  const grouped: ToolItem[] = [];
  for (const item of items) {
    const { tc } = item;
    const last = grouped[grouped.length - 1];
    const lastName = last?.type === 'toolcall' ? last.tc.name : last?.name;
    const name = last && sharedGroupName(lastName, tc.name);
    if (!last || !name) {
      grouped.push({ type: 'toolcall', tc });
    } else if (last.type === 'toolcall') {
      grouped[grouped.length - 1] = { type: 'toolcall-group', name, calls: [last.tc, tc] };
    } else {
      last.name = name;
      last.calls.push(tc);
    }
  }
  return grouped;
}

export type RenderItem =
  | { type: 'message'; msg: any }
  | ToolItem
  | { type: 'toolcall-run'; items: ToolItem[] }
  | { type: 'thread-event'; event: ThreadEvent }
  | { type: 'compaction-event'; event: CompactionEvent }
  | { type: 'workflow-event-group'; events: ThreadEvent[] }
  | { type: 'factory-card'; card: FactoryTimelineCard };

/**
 * Which sides of the loaded message window are truncated by pagination.
 * Thread/compaction events are loaded in full while messages are paged, so an
 * event outside the loaded range would pile up at the edge of the list
 * instead of between the messages it belongs to.
 */
export interface MessageWindowBounds {
  hasOlder?: boolean;
  hasNewer?: boolean;
}

/** Earliest and latest timestamps of the loaded messages and their tool calls. */
function messageTimeRange(messages: any[]): { min: string; max: string } | null {
  let min = '';
  let max = '';
  const visit = (ts: string | undefined) => {
    if (!ts) return;
    if (!min || ts < min) min = ts;
    if (!max || ts > max) max = ts;
  };
  for (const msg of messages) {
    visit(msg.timestamp);
    for (const tc of msg.toolCalls ?? []) visit(tc.timestamp);
  }
  return min ? { min, max } : null;
}

/** The thread and compaction events that fall inside the loaded message window. */
interface WindowEvents {
  threadEvents?: ThreadEvent[];
  compactionEvents?: CompactionEvent[];
}

/**
 * Keep only the events whose timestamp falls inside the loaded message window.
 * With the full history loaded every event is kept.
 */
export function clipEventsToMessageWindow(
  messages: any[],
  threadEvents: ThreadEvent[] | undefined,
  compactionEvents: CompactionEvent[] | undefined,
  bounds: MessageWindowBounds | undefined,
): WindowEvents {
  if (!bounds?.hasOlder && !bounds?.hasNewer) return { threadEvents, compactionEvents };
  const range = messageTimeRange(messages);
  // Nothing to anchor the events to yet — show none until messages load.
  if (!range) return { threadEvents: [], compactionEvents: [] };
  const before = bounds.hasOlder ? range.min : '';
  const after = bounds.hasNewer ? range.max : '';
  const inWindow = (ts: string | undefined) =>
    !ts || ((!before || ts >= before) && (!after || ts <= after));
  return {
    threadEvents: threadEvents?.filter((e) => inWindow(e.createdAt)),
    compactionEvents: compactionEvents?.filter((e) => inWindow(e.timestamp)),
  };
}

/** When a tool item happened: its call, or the first call of its group. */
function toolItemTimestamp(item: ToolItem): string | undefined {
  return item.type === 'toolcall' ? item.tc.timestamp : item.calls[0]?.timestamp;
}

/** Get timestamp for a render item (used for chronological interleaving with events) */
export function getItemTimestamp(item: RenderItem): string {
  return rawItemTimestamp(item) || '';
}

function rawItemTimestamp(item: RenderItem): string | null | undefined {
  if (isToolItem(item)) return toolItemTimestamp(item);
  if (item.type === 'toolcall-run') return toolItemTimestamp(item.items[0]);
  return eventItemTimestamp(item);
}

function eventItemTimestamp(
  item: Exclude<RenderItem, ToolItem | { type: 'toolcall-run' }>,
): string | null | undefined {
  switch (item.type) {
    case 'message':
      return item.msg.timestamp;
    case 'thread-event':
      return item.event.createdAt;
    case 'compaction-event':
      return item.event.timestamp;
    case 'workflow-event-group':
      return item.events[0]?.createdAt;
    case 'factory-card':
      return item.card.at;
  }
}

/** Get a stable key for a render item */
export function getItemKey(item: RenderItem): string {
  if (item.type === 'message') return item.msg.id;
  if (item.type === 'toolcall') return item.tc.id;
  if (item.type === 'toolcall-group') return item.calls[0].id;
  if (item.type === 'toolcall-run') {
    const first = item.items[0];
    return first.type === 'toolcall' ? first.tc.id : first.calls[0].id;
  }
  if (item.type === 'thread-event') return item.event.id;
  if (item.type === 'compaction-event') return `compact-${item.event.timestamp}`;
  if (item.type === 'workflow-event-group') return `workflow-${item.events[0]?.id}`;
  if (item.type === 'factory-card') return `factory-${factoryCardKey(item.card)}`;
  return '';
}

/** Build an id -> grouped-item-index map for imperative scroll/search targets. */
export function buildRenderItemIdIndexMap(items: RenderItem[]): Map<string, number> {
  const map = new Map<string, number>();

  const addToolItem = (item: ToolItem, index: number) => {
    if (item.type === 'toolcall') {
      map.set(item.tc.id, index);
      return;
    }
    for (const call of item.calls) {
      map.set(call.id, index);
    }
  };

  items.forEach((item, index) => {
    if (item.type === 'message') {
      map.set(item.msg.id, index);
    } else if (item.type === 'toolcall' || item.type === 'toolcall-group') {
      addToolItem(item, index);
    } else if (item.type === 'toolcall-run') {
      for (const toolItem of item.items) addToolItem(toolItem, index);
    } else if (item.type === 'thread-event') {
      map.set(item.event.id, index);
    } else if (item.type === 'workflow-event-group') {
      for (const event of item.events) map.set(event.id, index);
    }
  });

  return map;
}

/**
 * True when a message renders as a real `UserMessageCard` that starts a prompt
 * section (and owns the sticky section header). Excludes runner auto-resume
 * and continuation markers (`isRunnerPromptAuthor`), which belong to the
 * interrupted turn rather than starting a new section.
 */
export function isUserCardMessage(
  msg: { role?: string | null; author?: string | null } | null | undefined,
): boolean {
  return Boolean(msg && msg.role === 'user' && !isRunnerPromptAuthor(msg.author));
}

/** What the Continue and Retry buttons send to go on with a turn that ended early. */
export const CONTINUE_PROMPT = 'Continue';

/**
 * True for a prompt that only asks the agent to go on, from a Continue button or
 * typed: it shows as a divider, not as a user card. It is still a prompt of the
 * user, so it starts a turn of its own (`isUserCardMessage`).
 */
export function isContinuePrompt(
  msg:
    | {
        role?: string | null;
        author?: string | null;
        content?: string | null;
        images?: readonly unknown[] | null;
      }
    | null
    | undefined,
): boolean {
  return (
    msg?.role === 'user' &&
    !msg.author &&
    !msg.images?.length &&
    msg.content?.trim() === CONTINUE_PROMPT
  );
}

type FlatItem = { type: 'message'; msg: any } | { type: 'toolcall'; tc: any };

interface AgentRelations {
  /** IDs of Task/Agent tool calls present in the loaded messages. */
  loadedAgentIds: Set<string>;
  /** Child tool calls keyed by their parent Task/Agent tool call ID. */
  childrenByParent: Map<string, any[]>;
}

/** A call that starts a subagent. */
export function isAgentToolName(name: string): boolean {
  return name === 'Task' || name === 'Agent';
}

/** Build a map of all tool calls by ID and collect child→parent relationships. */
function collectAgentRelations(messages: any[]): AgentRelations {
  const loadedAgentIds = new Set<string>();
  const childrenByParent = new Map<string, any[]>();
  for (const msg of messages) {
    for (const tc of msg.toolCalls ?? []) {
      if (isAgentToolName(tc.name)) loadedAgentIds.add(tc.id);
      if (tc.parentToolCallId) {
        const siblings = childrenByParent.get(tc.parentToolCallId) ?? [];
        siblings.push(tc);
        childrenByParent.set(tc.parentToolCallId, siblings);
      }
    }
  }
  return { loadedAgentIds, childrenByParent };
}

/** Plan files: `.plan`, `plan.md`, or `~/.claude/plans/*.md`. */
function isPlanFilePath(fp: string): boolean {
  return /\.plan$/i.test(fp) || /plan\.md$/i.test(fp) || /\.claude\/plans\/[^/]+\.md$/i.test(fp);
}

/** Return the content written by a Write tool call when it targets a plan file. */
function extractWrittenPlanContent(tc: any): string | undefined {
  try {
    const inp = isString(tc.input) ? JSON.parse(tc.input) : tc.input;
    const fp: string = inp?.file_path || '';
    if (isPlanFilePath(fp) && isString(inp?.content)) return inp.content;
  } catch {
    /* ignore parse errors */
  }
  return undefined;
}

/**
 * Emit Think tool calls BEFORE the message text so the thinking appears above
 * the response in the UI (natural reading order). Also ensures every tool call
 * has a timestamp (falling back to the parent message).
 */
function pushThinkToolCalls(msg: any, relations: AgentRelations, flat: FlatItem[]): void {
  for (const tc of msg.toolCalls ?? []) {
    if (!tc.timestamp) tc.timestamp = msg.timestamp;
    if (tc.name === 'Think' && !relations.loadedAgentIds.has(tc.parentToolCallId)) {
      flat.push({ type: 'toolcall', tc });
    }
  }
}

/** Whether a tool call is rendered in the main (non-Think) tool-call pass. */
function isMainPassToolCall(tc: any, loadedAgentIds: Set<string>): boolean {
  // Think is already emitted before the message text.
  // EnterPlanMode carries no useful data (empty input) — the actual plan
  // content is rendered by ExitPlanMode.
  if (tc.name === 'Think' || tc.name === 'EnterPlanMode') return false;
  // Hide children only when their agent card is in the loaded page.
  // After refresh, pagination can leave the parent in an older page.
  return !loadedAgentIds.has(tc.parentToolCallId);
}

/**
 * Attach render-time annotations to a main-pass tool call. Returns the updated
 * "last written plan content" so ExitPlanMode can show it.
 */
function annotateToolCall(
  tc: any,
  msg: any,
  relations: AgentRelations,
  lastWrittenPlanContent: string | undefined,
): string | undefined {
  // Track the most recent Write to a plan file
  if (tc.name === 'Write') {
    lastWrittenPlanContent = extractWrittenPlanContent(tc) ?? lastWrittenPlanContent;
  }
  // Attach plan text for ExitPlanMode: prefer the content written to plan.md,
  // then fall back to the parent assistant message content
  if (tc.name === 'ExitPlanMode') {
    tc.planText = lastWrittenPlanContent || msg.content?.trim() || undefined;
  }
  // Attach child tool calls to Task tools for nested rendering
  if (isAgentToolName(tc.name) && relations.childrenByParent.has(tc.id)) {
    tc.childToolCalls = relations.childrenByParent.get(tc.id);
  }
  return lastWrittenPlanContent;
}

/**
 * Only add a message bubble if there's actual text content or image attachments.
 * Skip if the message has an ExitPlanMode tool call — the plan text will be shown
 * inside the ExitPlanModeCard instead.
 */
function shouldRenderMessageBubble(msg: any, hasExitPlanMode: boolean): boolean {
  const hasText = Boolean(msg.content && msg.content.trim());
  const hasImages = Array.isArray(msg.images) && msg.images.length > 0;
  return (hasText || hasImages) && !hasExitPlanMode;
}

/** Flatten all messages into a single stream of message / toolcall items. */
function flattenMessages(messages: any[], relations: AgentRelations): FlatItem[] {
  const flat: FlatItem[] = [];
  // Collect Write tool calls that wrote plan files, so ExitPlanMode can use their content
  let lastWrittenPlanContent: string | undefined;
  const jobCards = foldCommandJobCards(messages);
  for (const msg of messages) {
    const hasExitPlanMode = msg.toolCalls?.some((tc: any) => tc.name === 'ExitPlanMode');
    pushThinkToolCalls(msg, relations, flat);
    if (shouldRenderMessageBubble(msg, hasExitPlanMode)) {
      flat.push({ type: 'message', msg });
    }
    for (const tc of msg.toolCalls ?? []) {
      if (!isMainPassToolCall(tc, relations.loadedAgentIds)) continue;
      if (jobCards.hidden.has(tc)) continue;
      lastWrittenPlanContent = annotateToolCall(tc, msg, relations, lastWrittenPlanContent);
      flat.push({ type: 'toolcall', tc: jobCards.replaced.get(tc) ?? tc });
    }
  }
  return flat;
}

/** Whether an event happened between two calls, so its card goes between them. */
type EventBetween = (before: string | undefined, after: string | undefined) => boolean;

/**
 * Tells where events cut the tool calls. A group or a run is one item placed by
 * its first call's time, so without a cut the card of an event inside it (a
 * compaction, a commit) falls below the whole run, and moves down as it grows.
 */
function eventCuts(events: RenderItem[]): EventBetween {
  const times = events.flatMap((event) => getItemTimestamp(event) || []).sort();
  return (before, after) => {
    if (!before || !after) return false;
    // The first event at or after the earlier call (an event sorts after a call of its time).
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle] < before) low = middle + 1;
      else high = middle;
    }
    return low < times.length && times[low] < after;
  };
}

/**
 * Group consecutive same-type tool calls (across message boundaries), cut where
 * an event happened between two of them.
 * Messages are kept in-order; only toolcall items get grouped.
 */
function groupFlatItems(flat: FlatItem[], eventBetween: EventBetween): RenderItem[] {
  const grouped: RenderItem[] = [];
  let pendingToolCalls: { tc: any }[] = [];

  const flushToolCalls = () => {
    if (pendingToolCalls.length > 0) {
      grouped.push(...groupConsecutiveToolCalls(pendingToolCalls));
      pendingToolCalls = [];
    }
  };

  for (const item of flat) {
    if (item.type === 'toolcall') {
      if (eventBetween(pendingToolCalls.at(-1)?.tc.timestamp, item.tc.timestamp)) flushToolCalls();
      pendingToolCalls.push(item);
    } else {
      flushToolCalls();
      grouped.push(item);
    }
  }
  flushToolCalls();
  return grouped;
}

function isTodoRenderItem(g: RenderItem): boolean {
  return (
    (g.type === 'toolcall' && isTodoListToolName(g.tc.name)) ||
    (g.type === 'toolcall-group' && isTodoListToolName(g.name))
  );
}

/**
 * The card shown for the thread's last task-list call. A `TaskCreate` /
 * `TaskUpdate` carries only one change, so it is shown as the checklist the
 * calls so far add up to, on the `TodoWrite` card.
 */
function todoCardCall(tc: any, todosByCallId: Map<string, unknown>): any {
  if (!isTaskListToolName(tc.name)) return tc;
  const todos = todosByCallId.get(tc.id);
  return todos ? { ...tc, name: 'TodoWrite', input: { todos } } : tc;
}

/**
 * Deduplicate task-list writes (TodoWrite, TaskCreate, TaskUpdate): only keep the
 * last one (the floating panel handles history). For groups, replace with a single
 * toolcall using the last call's data.
 */
function dedupeTodoItems(grouped: RenderItem[], messages: any[]): RenderItem[] {
  let lastTodoIdx = -1;
  for (let i = grouped.length - 1; i >= 0; i--) {
    if (isTodoRenderItem(grouped[i])) {
      lastTodoIdx = i;
      break;
    }
  }
  if (lastTodoIdx < 0) return grouped;
  const todosByCallId = new Map(
    buildTodoSnapshots(collectTodoToolCalls(messages)).map((s) => [s.toolCallId, s.todos]),
  );
  const deduped: RenderItem[] = [];
  for (let i = 0; i < grouped.length; i++) {
    const g = grouped[i];
    const isTodoItem = isTodoRenderItem(g);
    if (isTodoItem && i !== lastTodoIdx) continue; // skip earlier task-list writes
    if (isTodoItem && g.type === 'toolcall-group') {
      deduped.push({
        type: 'toolcall',
        tc: todoCardCall(g.calls[g.calls.length - 1], todosByCallId),
      });
    } else if (isTodoItem && g.type === 'toolcall') {
      deduped.push({ type: 'toolcall', tc: todoCardCall(g.tc, todosByCallId) });
    } else {
      deduped.push(g);
    }
  }
  return deduped;
}

function isToolItem(item: RenderItem | undefined): item is ToolItem {
  return item?.type === 'toolcall' || item?.type === 'toolcall-group';
}

/** When the last call of a tool item, or of a run's last item, was made. */
function lastCallTimestamp(item: ToolItem | { type: 'toolcall-run'; items: ToolItem[] }) {
  const tool = item.type === 'toolcall-run' ? item.items[item.items.length - 1] : item;
  return tool.type === 'toolcall' ? tool.tc.timestamp : tool.calls.at(-1)?.timestamp;
}

/**
 * Wrap consecutive tool call items into a single toolcall-run for tighter
 * spacing, cut where an event happened between two of them.
 */
function wrapToolCallRuns(items: RenderItem[], eventBetween: EventBetween): RenderItem[] {
  const final: RenderItem[] = [];
  for (const item of items) {
    const last = final[final.length - 1];
    if (!isToolItem(item) || !(isToolItem(last) || last?.type === 'toolcall-run')) {
      final.push(item);
    } else if (eventBetween(lastCallTimestamp(last), toolItemTimestamp(item))) {
      final.push(item);
    } else if (last.type === 'toolcall-run') {
      last.items.push(item);
    } else {
      final[final.length - 1] = { type: 'toolcall-run', items: [last, item] };
    }
  }
  return final;
}

/** Whether a thread event gets its own timeline row. */
function isTimelineThreadEvent(e: ThreadEvent): boolean {
  return (
    // gRPC v2 persists durable agent lifecycle events for replay/auditing.
    // They have no timeline card, so including them would create invisible
    // virtual rows (and large blank gaps) between actual chat messages.
    !isRunnerAgentEventType(e.type) &&
    e.type !== 'git:changed' &&
    e.type !== 'compact_boundary' &&
    // Consumed by ThreadChatView to render the per-session changed-files
    // summary at the end of each session — not as a standalone event card.
    e.type !== 'changed_files_summary' &&
    // Run outcomes feed the per-turn end bar. Only stops get a timeline row, at
    // the moment they happened, so "Continue" (which resumes the same turn)
    // never erases the record that the user stopped it.
    (e.type !== 'turn_outcome' || isStoppedOutcome(e))
  );
}

/**
 * While the thread is still stopped, its latest stop is shown by the status
 * tail's stopped card (with Continue), so it gets no timeline row. Dropping it
 * here (not rendering it empty) matters: an empty virtual row still takes its
 * estimated height plus the row gap, leaving blank space under the last message.
 */
function withoutPendingStop(events: ThreadEvent[], threadStatus?: string): ThreadEvent[] {
  if (threadStatus !== 'stopped') return events;
  const latestOutcome = events.findLast((e) => e.type === 'turn_outcome');
  if (!latestOutcome || !isStoppedOutcome(latestOutcome)) return events;
  return events.filter((e) => e !== latestOutcome);
}

function isStoppedOutcome(e: ThreadEvent): boolean {
  if (e.type !== 'turn_outcome') return false;
  try {
    const data = isString(e.data) ? JSON.parse(e.data) : e.data;
    return data?.status === 'stopped';
  } catch {
    return false;
  }
}

/**
 * Group workflow events: all events sharing the same workflowId become a
 * single workflow-event-group item. Git events (git:stage, git:commit, etc.)
 * carry the workflowId when emitted from a workflow pipeline. Remaining events
 * become individual thread-event items.
 */
function isStandaloneTimelineEvent(event: ThreadEvent): boolean {
  return (
    isGitTimelineEventType(event.type) ||
    isStoppedOutcome(event) ||
    // Sandbox / provider failures (thread-sandboxes) render as error cards.
    event.type === 'sandbox:error' ||
    event.type === 'sandbox:recovered' ||
    // Why the thread's automation run failed.
    event.type === 'automation:failed' ||
    // The worktree a new worktree thread was given (or the live setup card).
    event.type === 'worktree:created' ||
    // A code tour created or updated for this thread.
    event.type === 'code_tour:updated'
  );
}

function buildThreadEventItems(threadEvents: ThreadEvent[]): RenderItem[] {
  const filteredEvents = threadEvents.filter(isTimelineThreadEvent);
  const workflowGroups = new Map<string, ThreadEvent[]>();
  const consumedEventIds = new Set<string>();

  // First pass: collect all events that carry a workflowId and group them
  for (const e of filteredEvents) {
    const wfId = parseThreadEventData(e.data).workflowId;
    if (!wfId) continue;
    if (!workflowGroups.has(wfId)) workflowGroups.set(wfId, []);
    workflowGroups.get(wfId)!.push(e);
    consumedEventIds.add(e.id);
  }

  const eventItems: RenderItem[] = [];
  // Build render items: workflow groups (sorted chronologically) + remaining individual events
  for (const [, events] of workflowGroups) {
    events.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    if (events.length > 0) {
      eventItems.push({ type: 'workflow-event-group' as const, events });
    }
  }

  for (const e of filteredEvents) {
    // Unrecognized standalone events render no card. Exclude them before
    // virtualization so they cannot leave empty rows and extra gaps.
    if (!consumedEventIds.has(e.id) && isStandaloneTimelineEvent(e)) {
      eventItems.push({ type: 'thread-event' as const, event: e });
    }
  }
  return eventItems;
}

/** Chronological comparator; items without a timestamp sort first. */
function compareByTimestamp(a: RenderItem, b: RenderItem): number {
  const tsA = getItemTimestamp(a);
  const tsB = getItemTimestamp(b);
  if (!tsA && !tsB) return 0;
  if (!tsA) return -1;
  if (!tsB) return 1;
  return tsA.localeCompare(tsB);
}

/**
 * The thread's items in order: messages and tool calls, with thread events
 * (git operations, sandbox errors), compactions and a factory run's cards
 * interleaved by time. A factory card newer than every message is left out:
 * the stream shows it below the latest turn's status (`isTrailingFactoryCard`).
 */
export function buildGroupedRenderItems(
  messages: any[],
  threadEvents?: ThreadEvent[],
  compactionEvents?: CompactionEvent[],
  threadStatus?: string,
  factoryCards?: FactoryTimelineCard[],
): RenderItem[] {
  const factoryItems: RenderItem[] = (factoryCards ?? [])
    .filter((card) => !isTrailingFactoryCard(card, messages))
    .map((card) => ({ type: 'factory-card' as const, card }));
  const compactionItems: RenderItem[] = (compactionEvents ?? []).map((event) => ({
    type: 'compaction-event' as const,
    event,
  }));
  const events = [
    ...buildThreadEventItems(withoutPendingStop(threadEvents ?? [], threadStatus)),
    ...compactionItems,
    ...factoryItems,
  ];

  const eventBetween = eventCuts(events);
  const flat = flattenMessages(messages, collectAgentRelations(messages));
  const final = wrapToolCallRuns(
    dedupeTodoItems(groupFlatItems(flat, eventBetween), messages),
    eventBetween,
  );
  if (events.length === 0) return final;
  return [...final, ...events].sort(compareByTimestamp);
}
