/**
 * The Claude CLI's background tasks (a Bash with `run_in_background`, a
 * background subagent, …) as `SDKClaudeProcess` sees them in the SDK's
 * message stream.
 *
 * Two jobs:
 * - Which tasks still run (`size`): while one does, a turn's `result` is not
 *   the end of the session and the input channel stays open. The rules are the
 *   SDK's: `background_tasks_changed` replaces the set (and heals a missed
 *   edge), `task_started` with `is_backgrounded` adds, a terminal
 *   `task_updated` or a `task_notification` removes, a `task_updated` with
 *   `is_backgrounded` adds. Ambient tasks (live-update watchers) never end on
 *   their own and are not tracked.
 * - What to tell the runtime (`observe`'s answer): a task is announced once it
 *   runs in the background and its output file is known (the tool result names
 *   `…/tasks/<task id>.output`), or at once when no tool started it; an
 *   announced task's end is announced when it leaves the set. The runtime keeps
 *   them as the thread's jobs, so the user sees what keeps the thread working.
 */

import { z } from 'zod';

import type { CLIBackgroundTaskEndedMessage, CLIBackgroundTaskStartedMessage } from './types.js';

type TaskEndStatus = CLIBackgroundTaskEndedMessage['status'];
type TaskAnnouncement = CLIBackgroundTaskStartedMessage | CLIBackgroundTaskEndedMessage;

/** What a `task_started` or `background_tasks_changed` entry says of a task. */
interface TaskInfo {
  taskType?: string;
  description?: string;
  /** Set once `task_started` was seen: the tool call that started it, or null for none. */
  toolUseId?: string | null;
}

/** The output file a tool result named for a task, and that tool call. */
interface TaskOutput {
  outputFile: string;
  toolUseId: string;
}

/** The most tool calls, task records and output files remembered (oldest dropped first). */
const MEMORY_LIMIT = 200;

/** `…/tasks/<task id>.output` in a tool result: the file the CLI writes a task's output to. */
const OUTPUT_FILE_PATTERN = /(\S*[\\/]tasks[\\/]([\w-]+)\.output)/g;

function isTerminalTaskStatus(status: string | undefined): boolean {
  return !!status && status !== 'pending' && status !== 'running' && status !== 'paused';
}

function remember<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > MEMORY_LIMIT) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

function endStatusOf(status: string | undefined): TaskEndStatus | undefined {
  switch (status) {
    case 'completed':
    case 'failed':
    case 'stopped':
    case 'killed':
      return status;
    default:
      return undefined;
  }
}

/** A tool call; `command` only for a call with a shell command (Bash). */
const toolCallBlock = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  input: z
    .object({ command: z.string().trim().min(1) })
    .optional()
    .catch(undefined),
});
/** A tool result; its content blocks without text read as empty text. */
const toolResultBlock = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z
    .union([z.string(), z.array(z.object({ text: z.string() }).catch({ text: '' }))])
    .optional(),
});
/** The content blocks of an assistant or user message. */
const messageContent = z.object({ message: z.object({ content: z.array(z.unknown()) }) });

type ToolResultBlock = z.infer<typeof toolResultBlock>;
type MessageContent = z.infer<typeof messageContent>;

/** What a task is shown as: its description, else its type. */
function describeTask(info: TaskInfo): string {
  return info.description || info.taskType || 'Background task';
}

/** The text of a tool result's content: a string, or the text of its blocks. */
function toolResultText(content: ToolResultBlock['content']): string {
  if (content === undefined) return '';
  if (!Array.isArray(content)) return content;
  return content.map((block) => block.text).join('\n');
}

export class BackgroundTasks {
  private live = new Set<string>();
  private info = new Map<string, TaskInfo>();
  private outputs = new Map<string, TaskOutput>();
  /** The shell command of each tool call that has one, by tool call id. */
  private commands = new Map<string, string>();
  private endStatus = new Map<string, TaskEndStatus>();
  private announced = new Set<string>();

  /** How many background tasks still run. */
  get size(): number {
    return this.live.size;
  }

  /** Reads one SDK message; answers the tasks to announce as started or ended. */
  observe(msg: any): TaskAnnouncement[] {
    if (msg?.type === 'system') {
      this.taskEvents.get(msg.subtype)?.(msg);
    } else {
      const content = messageContent.safeParse(msg);
      if (content.success) this.readContent(content.data);
    }
    return this.announcements();
  }

  /** Notes the shell commands of tool calls and the output files tool results name. */
  private readContent(content: MessageContent): void {
    for (const raw of content.message.content) {
      const call = toolCallBlock.safeParse(raw);
      if (call.success && call.data.input) {
        remember(this.commands, call.data.id, call.data.input.command);
      }
      const result = toolResultBlock.safeParse(raw);
      if (result.success) this.readToolResult(result.data);
    }
  }

  /** Notes the output file a tool result names for a task (`…/tasks/<task id>.output`). */
  private readToolResult(block: ToolResultBlock): void {
    for (const match of toolResultText(block.content).matchAll(OUTPUT_FILE_PATTERN)) {
      remember(this.outputs, match[2], { outputFile: match[1], toolUseId: block.tool_use_id });
    }
  }

  /** The task events of the SDK's `system` messages, by subtype. */
  private readonly taskEvents = new Map<string, (msg: any) => void>([
    [
      'background_tasks_changed',
      (msg: any) => {
        const tasks: any[] = (msg.tasks ?? []).filter((t: any) => !t.ambient);
        for (const task of tasks) {
          this.note(task.task_id, { taskType: task.task_type, description: task.description });
        }
        this.live = new Set(tasks.map((t) => t.task_id));
      },
    ],
    [
      'task_started',
      (msg: any) => {
        this.note(msg.task_id, {
          taskType: msg.task_type,
          description: msg.description,
          toolUseId: msg.tool_use_id ?? null,
        });
        if (msg.is_backgrounded && !msg.ambient) this.live.add(msg.task_id);
      },
    ],
    [
      'task_updated',
      (msg: any) => {
        const { status, is_backgrounded, description } = msg.patch ?? {};
        if (description) this.note(msg.task_id, { description });
        if (isTerminalTaskStatus(status)) this.ended(msg.task_id, status);
        else if (is_backgrounded) this.live.add(msg.task_id);
      },
    ],
    ['task_notification', (msg: any) => this.ended(msg.task_id, msg.status)],
  ]);

  private note(taskId: string, info: TaskInfo): void {
    const known = this.info.get(taskId) ?? {};
    const merged: TaskInfo = { ...known };
    if (info.taskType) merged.taskType = info.taskType;
    if (info.description) merged.description = info.description;
    if (info.toolUseId !== undefined) merged.toolUseId = info.toolUseId;
    remember(this.info, taskId, merged);
  }

  private ended(taskId: string, status: string | undefined): void {
    const end = endStatusOf(status);
    if (end && !this.endStatus.has(taskId)) remember(this.endStatus, taskId, end);
    this.live.delete(taskId);
  }

  private announcements(): TaskAnnouncement[] {
    const out: TaskAnnouncement[] = [];
    for (const taskId of this.announced) {
      if (this.live.has(taskId)) continue;
      this.announced.delete(taskId);
      out.push({
        type: 'background_task_ended',
        taskId,
        status: this.endStatus.get(taskId) ?? 'completed',
      });
    }
    for (const taskId of this.live) {
      if (this.announced.has(taskId)) continue;
      const started = this.started(taskId);
      if (!started) continue;
      this.announced.add(taskId);
      this.endStatus.delete(taskId);
      out.push(started);
    }
    return out;
  }

  /** The announcement of a running task, or null while its output file is not known yet. */
  private started(taskId: string): CLIBackgroundTaskStartedMessage | null {
    const info = this.info.get(taskId) ?? {};
    const output = this.outputs.get(taskId);
    // A task a tool started is announced with its output file, which the tool's result names.
    if (!output && info.toolUseId !== null) return null;
    const description = describeTask(info);
    return {
      type: 'background_task_started',
      taskId,
      taskType: info.taskType ?? 'unknown',
      description,
      command: this.commandOf(output?.toolUseId ?? info.toolUseId) ?? description,
      outputFile: output?.outputFile,
    };
  }

  private commandOf(toolUseId: string | null | undefined): string | undefined {
    return toolUseId ? this.commands.get(toolUseId) : undefined;
  }
}
