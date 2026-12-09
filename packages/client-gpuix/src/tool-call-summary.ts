/**
 * What a tool call's collapsed card says: the tool's label and a one-line
 * summary of its input (the file, the command, the pattern), the same words the
 * web client's cards show (`client/src/components/tool-cards/format-utils.ts`).
 */

import type { IconName } from '@funny/gpuix-ui/icon';
import { isJsonObject, type JsonObject, type JsonValue } from '@funny/shared/json';

type ToolInput = JsonObject;
type Summarize = (input: ToolInput) => string | null;

const LABELS = new Map<string, string>(
  Object.entries({
    Read: 'Read File',
    Write: 'Write File',
    Edit: 'Edit File',
    MultiEdit: 'Edit File',
    Bash: 'Run Command',
    Glob: 'Find Files',
    Grep: 'Search Code',
    WebFetch: 'Fetch URL',
    WebSearch: 'Web Search',
    Task: 'Subagent',
    Agent: 'Subagent',
    TodoWrite: 'Todos',
    updateTodos: 'Todos',
    todo_write: 'Todos',
    NotebookEdit: 'Edit Notebook',
    AskUserQuestion: 'Question',
    Think: 'Thinking',
    ToolSearch: 'Load tools',
    Skill: 'Skill',
    TaskCreate: 'New task',
    TaskUpdate: 'Update task',
    Monitor: 'Monitor',
    SendMessage: 'Send message',
    Command: 'Command',
    Background: 'Command',
    apply_patch: 'Apply patch',
    ApplyPatch: 'Apply patch',
    update_plan: 'Update plan',
  } satisfies Record<string, string>),
);

/** A non-blank string field of the parsed input (`parseInput` is the JSON boundary). */
function text(value: JsonValue | undefined): string | null {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- picks the string fields of input already parsed from JSON at `parseInput`
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}
const field =
  (key: string): Summarize =>
  (input) =>
    text(input[key]);

const SHELL_WRAPPER = /^(?:\/usr)?(?:\/bin\/)?(?:bash|sh|zsh)\s+-l?c\s+(['"])([\s\S]*)\1\s*$/;

/** The command inside a shell wrapper (`/bin/bash -lc '…'`), unescaped. */
function unwrapShellCommand(command: string): string {
  const match = command.trim().match(SHELL_WRAPPER);
  if (!match) return command;
  const [, quote, body = ''] = match;
  return quote === "'" ? body.replace(/'\\''/g, "'") : body.replace(/\\(["\\$`])/g, '$1');
}

function todoSummary(input: ToolInput): string | null {
  const todos = input.todos;
  if (!Array.isArray(todos)) return null;
  const done = todos.filter((todo) => isJsonObject(todo) && todo.status === 'completed').length;
  return `${done}/${todos.length} done`;
}

function patchSummary(input: ToolInput): string | null {
  const patch = text(input.input) ?? text(input.patch);
  if (!patch) return null;
  const paths = [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((match) =>
    (match[1] ?? '').trim(),
  );
  if (paths.length === 0) return null;
  return paths.length === 1 ? paths[0]! : `${paths[0]} +${paths.length - 1}`;
}

const SUMMARIES = new Map<string, Summarize>(
  Object.entries({
    Read: field('file_path'),
    Write: field('file_path'),
    Edit: field('file_path'),
    MultiEdit: field('file_path'),
    Bash: (input) => {
      const command = text(input.command);
      return command ? unwrapShellCommand(command) : null;
    },
    Glob: field('pattern'),
    Grep: field('pattern'),
    Task: field('description'),
    Agent: field('description'),
    WebSearch: field('query'),
    WebFetch: field('url'),
    NotebookEdit: field('notebook_path'),
    TodoWrite: todoSummary,
    updateTodos: todoSummary,
    todo_write: todoSummary,
    ToolSearch: (input) =>
      text(input.query)
        ?.replace(/^select:/, '')
        .replace(/,/g, ', ') ?? null,
    Skill: field('skill'),
    TaskCreate: field('subject'),
    Monitor: (input) => text(input.description) ?? text(input.command),
    SendMessage: (input) => text(input.summary) ?? text(input.to),
    apply_patch: patchSummary,
    ApplyPatch: patchSummary,
  } satisfies Record<string, Summarize>),
);

/** `mcp__<server>__<tool>`: the server and the tool, or null for a built-in tool. */
function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  return match ? { server: match[1]!, tool: match[2]! } : null;
}

export function nativeToolLabel(name: string): string {
  const mcp = parseMcpToolName(name);
  if (mcp) return mcp.tool.replace(/_/g, ' ');
  return LABELS.get(name) ?? name;
}

function parseInput(input: string | undefined): ToolInput {
  if (!input) return {};
  try {
    // SAFETY: JSON.parse only yields JSON values.
    const parsed = JSON.parse(input) as JsonValue;
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The one-line summary of a call's input, or null when the tool has none. */
export function nativeToolSummary(name: string, input: string | undefined): string | null {
  const parsed = parseInput(input);
  const mcp = parseMcpToolName(name);
  if (mcp) return mcp.server;
  const summary = (SUMMARIES.get(name) ?? field('description'))(parsed);
  if (!summary) return null;
  // One line: the card's header never wraps.
  const firstLine = summary.split('\n').find((line) => line.trim().length > 0) ?? summary;
  return firstLine.trim();
}

export function nativeToolIcon(name: string): IconName {
  if (name === 'Read' || name === 'Write' || name === 'Edit' || name === 'MultiEdit') return 'file';
  if (name === 'Bash') return 'activity';
  if (name === 'TodoWrite' || name === 'updateTodos' || name === 'todo_write')
    return 'circle-check';
  if (name === 'Task' || name === 'Agent') return 'user';
  if (name === 'AskUserQuestion') return 'chat';
  return 'settings';
}
