/**
 * Pure translation between `codex app-server` and funny's message protocol:
 *
 * - the server's thread items (`agentMessage`, `commandExecution`, …) into
 *   the item shapes `CodexProcess` turns into cards (`CodexItem`, the shapes
 *   `@openai/codex-sdk` used to report);
 * - its plan updates into a todo list;
 * - its questions (`item/tool/requestUserInput`) into an `AskUserQuestion`
 *   card, and the card's answer back into Codex's answers;
 * - its approval requests into the tool name and input of an approval card.
 *
 * Every field read from the server is checked here, never at the call site.
 */
import {
  definedJsonFields,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from '@funny/shared/json';
import { z } from 'zod';

// ── funny-side item shapes ────────────────────────────────────────

export type CodexItemStatus = 'in_progress' | 'completed' | 'failed';
export type CodexTodoStatus = 'pending' | 'in_progress' | 'completed';

export type CodexItem =
  | { id: string; type: 'agent_message'; text: string }
  | { id: string; type: 'reasoning'; text: string }
  | {
      id: string;
      type: 'command_execution';
      command: string;
      aggregated_output: string;
      exit_code?: number;
      status: CodexItemStatus;
    }
  | {
      id: string;
      type: 'file_change';
      changes: Array<{ path: string; kind: string; diff?: string }>;
      status: CodexItemStatus;
    }
  | {
      id: string;
      type: 'mcp_tool_call';
      server: string;
      tool: string;
      arguments: JsonValue;
      result?: JsonValue;
      error?: { message: string };
      status: CodexItemStatus;
    }
  | { id: string; type: 'web_search'; query: string }
  | {
      id: string;
      type: 'todo_list';
      items: Array<{ text: string; status: CodexTodoStatus }>;
    }
  | { id: string; type: 'error'; message: string };

// ── app-server items ──────────────────────────────────────────────

/** `inProgress` / `declined` and the rest onto the three statuses cards show. */
function itemStatus(status: string): CodexItemStatus {
  if (status === 'inProgress') return 'in_progress';
  if (status === 'completed') return 'completed';
  return 'failed';
}

const str = z.string();
const nullableStr = z.string().nullish();

const appItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('agentMessage'), id: str, text: str }).passthrough(),
  z
    .object({
      type: z.literal('reasoning'),
      id: str,
      summary: z.array(str).nullish(),
      content: z.array(str).nullish(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('commandExecution'),
      id: str,
      command: str,
      status: str,
      aggregatedOutput: nullableStr,
      exitCode: z.number().nullish(),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('fileChange'),
      id: str,
      status: str,
      changes: z.array(
        z
          .object({
            path: str,
            kind: z.object({ type: str }).passthrough(),
            diff: nullableStr,
          })
          .passthrough(),
      ),
    })
    .passthrough(),
  z
    .object({
      type: z.literal('mcpToolCall'),
      id: str,
      server: str,
      tool: str,
      status: str,
      error: z.object({ message: str }).passthrough().nullish(),
    })
    .passthrough(),
  z.object({ type: z.literal('webSearch'), id: str, query: str }).passthrough(),
]);

/**
 * The card-side shape of a server item, or null for items funny shows no card
 * for (the user's own message, review markers, sub-agents, …).
 */
export function toCodexItem(raw: JsonValue | undefined): CodexItem | null {
  const parsed = appItemSchema.safeParse(raw);
  if (!parsed.success || !isJsonObject(raw)) return null;
  const item = parsed.data;
  switch (item.type) {
    case 'agentMessage':
      return { id: item.id, type: 'agent_message', text: item.text };
    case 'reasoning':
      return {
        id: item.id,
        type: 'reasoning',
        text: [...(item.summary ?? []), ...(item.content ?? [])].join('\n\n'),
      };
    case 'commandExecution':
      return {
        id: item.id,
        type: 'command_execution',
        command: item.command,
        aggregated_output:
          item.aggregatedOutput || (item.status === 'declined' ? 'Declined: not approved.' : ''),
        exit_code: item.exitCode ?? undefined,
        status: itemStatus(item.status),
      };
    case 'fileChange':
      return {
        id: item.id,
        type: 'file_change',
        changes: item.changes.map((change) => ({
          path: change.path,
          kind: change.kind.type,
          diff: change.diff ?? undefined,
        })),
        status: itemStatus(item.status),
      };
    case 'mcpToolCall':
      return {
        id: item.id,
        type: 'mcp_tool_call',
        server: item.server,
        tool: item.tool,
        // Arguments and result are open JSON: read from the payload itself.
        arguments: raw.arguments ?? null,
        result: raw.result ?? undefined,
        error: item.error ?? undefined,
        status: itemStatus(item.status),
      };
    case 'webSearch':
      return { id: item.id, type: 'web_search', query: item.query };
  }
}

const planSchema = z.array(z.object({ step: str, status: str }).passthrough());

/** A `turn/plan/updated` plan as a todo list item, or null when unreadable. */
const TODO_STATUSES = new Map<string, CodexTodoStatus>([
  ['completed', 'completed'],
  ['inProgress', 'in_progress'],
]);

export function planToTodoItem(id: string, plan: JsonValue | undefined): CodexItem | null {
  const parsed = planSchema.safeParse(plan);
  if (!parsed.success) return null;
  return {
    id,
    type: 'todo_list',
    items: parsed.data.map((step) => ({
      text: step.step,
      status: TODO_STATUSES.get(step.status) ?? 'pending',
    })),
  };
}

// ── questions ─────────────────────────────────────────────────────

const questionSchema = z
  .object({
    id: str,
    header: str,
    question: str,
    isOther: z.boolean().nullish(),
    isSecret: z.boolean().nullish(),
    options: z.array(z.object({ label: str, description: str }).passthrough()).nullish(),
  })
  .passthrough();

const userInputRequestSchema = z
  .object({
    threadId: str,
    turnId: str,
    itemId: str,
    questions: z.array(questionSchema).min(1),
  })
  .passthrough();

export type CodexUserInputRequest = z.infer<typeof userInputRequestSchema>;

export function parseUserInputRequest(params: JsonObject): CodexUserInputRequest | null {
  const parsed = userInputRequestSchema.safeParse(params);
  return parsed.success ? parsed.data : null;
}

/** The questions as an `AskUserQuestion` input, the card funny already shows. */
export function askUserQuestionInput(request: CodexUserInputRequest) {
  return {
    questions: request.questions.map((q) => ({
      header: q.header || q.id,
      question: q.question,
      multiSelect: false,
      options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })),
    })),
  };
}

/**
 * Codex's answers from the text the question card sends back:
 *
 *     [Header] Question
 *     → Label — Description
 *     → Other — free text
 *
 * An option's label is the answer; anything else is the user's own text. A
 * question the text does not name (the user typed a reply in the composer
 * instead) gets the whole text.
 */
/** `ToolRequestUserInputResponse.answers`: each question id's answers. */
export interface CodexAnswers {
  [questionId: string]: { answers: string[] };
}

/** What {@link answersFromText} reads of a question request. */
export interface AskedQuestions {
  questions: ReadonlyArray<{
    id: string;
    header: string;
    options?: ReadonlyArray<{ label: string }> | null;
  }>;
}

export function answersFromText(request: AskedQuestions, text: string): CodexAnswers {
  const blocks = new Map<string, string[]>();
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const header = /^\[(.+?)\]/.exec(lines[0]?.trim() ?? '')?.[1];
    if (!header) continue;
    blocks.set(
      header,
      lines
        .slice(1)
        .map((line) => line.replace(/^\s*→\s*/, '').trim())
        .filter(Boolean),
    );
  }
  const answers: CodexAnswers = {};
  for (const q of request.questions) {
    const lines = blocks.get(q.header || q.id);
    if (!lines?.length) {
      answers[q.id] = { answers: [text.trim()] };
      continue;
    }
    const labels = new Set((q.options ?? []).map((o) => o.label));
    answers[q.id] = {
      answers: lines.map((line) => {
        const dash = line.indexOf(' — ');
        const label = dash === -1 ? line : line.slice(0, dash).trim();
        if (labels.has(label)) return label;
        return dash === -1 ? line : line.slice(dash + 3).trim();
      }),
    };
  }
  return answers;
}

// ── approvals ─────────────────────────────────────────────────────

const commandApprovalSchema = z
  .object({ threadId: str, turnId: str, itemId: str, command: nullableStr, reason: nullableStr })
  .passthrough();

const fileApprovalSchema = z
  .object({ threadId: str, turnId: str, itemId: str, reason: nullableStr, grantRoot: nullableStr })
  .passthrough();

/**
 * What an approval card shows: the tool funny names it and its input, in the
 * form saved rules use (`serializeToolInput`): a `Bash` command as itself,
 * anything else as JSON.
 */
export interface CodexApproval {
  threadId: string;
  itemId: string;
  toolName: 'Bash' | 'Edit';
  toolInput: string;
}

/**
 * The card for an `item/commandExecution/requestApproval` or
 * `item/fileChange/requestApproval`, or null when the request is unreadable.
 * A file change's request carries no paths: they come from the item Codex
 * started just before (`changes`).
 */
export function approvalCard(
  method: string,
  params: JsonObject,
  changes: (itemId: string) => Array<{ path: string; kind: string; diff?: string }> | undefined,
): CodexApproval | null {
  if (method === 'item/commandExecution/requestApproval') {
    const parsed = commandApprovalSchema.safeParse(params);
    if (!parsed.success) return null;
    const { command, reason } = parsed.data;
    return {
      threadId: parsed.data.threadId,
      itemId: parsed.data.itemId,
      toolName: 'Bash',
      // A network or permission request may come without a command.
      toolInput: command || reason || '',
    };
  }
  if (method === 'item/fileChange/requestApproval') {
    const parsed = fileApprovalSchema.safeParse(params);
    if (!parsed.success) return null;
    const { reason, grantRoot } = parsed.data;
    const files = changes(parsed.data.itemId) ?? [];
    return {
      threadId: parsed.data.threadId,
      itemId: parsed.data.itemId,
      toolName: 'Edit',
      toolInput: JSON.stringify(
        definedJsonFields({
          file_path: files[0]?.path,
          files: files.length > 1 ? files.map((f) => f.path) : undefined,
          description: reason || undefined,
          grant_root: grantRoot || undefined,
        }),
      ),
    };
  }
  return null;
}

/** funny's decision as the server's: `allow_always` lasts the session, a saved rule covers later ones. */
export function approvalDecision(decision: 'allow_once' | 'allow_always' | 'deny') {
  if (decision === 'allow_once') return 'accept';
  if (decision === 'allow_always') return 'acceptForSession';
  return 'decline';
}
