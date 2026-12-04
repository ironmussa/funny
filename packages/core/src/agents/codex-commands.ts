/**
 * Codex's slash commands, run on the thread's live app-server connection
 * instead of as a model turn: `/help` and `/status` answer locally, the
 * listings (`/mcp`, `/skills`, `/apps`, `/plugins`) read the server, and
 * `/review` and `/compact` run a server operation on the thread.
 */
import { CODEX_COMMANDS, CODEX_UNSUPPORTED_COMMANDS } from '@funny/shared/codex-commands';
import { z } from 'zod';

import { codexReviewTarget, type CodexAppServer } from './codex-app-server.js';
import type { ClaudeProcessOptions } from './types.js';

export interface CodexCommandContext {
  server: CodexAppServer;
  threadId: string;
  options: ClaudeProcessOptions;
  /** Whether the thread has a turn to compact (a resumed one, or one run here). */
  hasHistory: boolean;
  /** Runs a turn-shaped operation; the caller hides its items from the thread. */
  runOperation: (run: () => Promise<string>) => Promise<string>;
}

/** What a command printed, and whether it compacted the conversation. */
export interface CodexCommandResult {
  output: string;
  compacted: boolean;
}

const LISTINGS = new Map(
  Object.entries({
    mcp: 'mcpServerStatus/list',
    skills: 'skills/list',
    apps: 'app/list',
    plugins: 'plugin/list',
  }),
);

const pageSchema = z.object({ nextCursor: z.string().nullish() }).passthrough();

/** Refuse a command Codex does not have, or one funny does not run. */
function checkKnownCommand(name: string): void {
  if (!Object.hasOwn(CODEX_COMMANDS, name)) {
    throw new Error(
      CODEX_UNSUPPORTED_COMMANDS.has(name)
        ? `/${name} is not supported in Funny. Use the Codex terminal for this operation.`
        : `Unknown Codex command /${name}. Use /help to see available commands.`,
    );
  }
  if (!LISTINGS.has(name) && !['help', 'status', 'compact', 'review'].includes(name)) {
    throw new Error(`/${name} must be executed from the Funny composer.`);
  }
}

/** Refuse a command with arguments it does not take, or one its thread cannot run. */
function checkCommand(context: CodexCommandContext, name: string, args: string): void {
  // Its commands start an app-server thread outside the read-only profile.
  if (context.options.readOnly)
    throw new Error('This thread may only read: commands are not available.');
  checkKnownCommand(name);
  if (name !== 'review' && args) throw new Error(`/${name} does not accept arguments.`);
  if (name === 'compact' && !context.hasHistory)
    throw new Error('Send a message before compacting this conversation.');
}

function statusText(context: CodexCommandContext): string {
  const { options } = context;
  return [
    `Session: ${context.threadId}`,
    `Model: ${options.model ?? 'default'}`,
    `Reasoning: ${options.effort ?? 'default'}`,
    `Permissions: ${options.originalPermissionMode ?? options.permissionMode ?? 'default'}`,
    `Directory: ${options.cwd}`,
  ].join('\n');
}

/** Every page of a server listing, as JSON text. */
async function listing(context: CodexCommandContext, name: string, method: string) {
  const pages: z.infer<typeof pageSchema>[] = [];
  let cursor: string | undefined;
  do {
    const page = await context.server.request(
      method,
      {
        cwds: ['skills', 'plugins'].includes(name) ? [context.options.cwd] : undefined,
        cursor,
      },
      pageSchema,
    );
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return JSON.stringify(pages.length === 1 ? pages[0] : pages, null, 2);
}

export async function runCodexCommand(
  context: CodexCommandContext,
  name: string,
  args: string,
): Promise<CodexCommandResult> {
  checkCommand(context, name, args);
  if (name === 'help') {
    const output = Object.entries(CODEX_COMMANDS)
      .map(([key, description]) => `/${key} — ${description}`)
      .join('\n');
    return { output, compacted: false };
  }
  if (name === 'status') return { output: statusText(context), compacted: false };
  const method = LISTINGS.get(name);
  if (method) return { output: await listing(context, name, method), compacted: false };

  const compact = name === 'compact';
  const output = await context.runOperation(() =>
    context.server.runTurn(compact ? 'thread/compact/start' : 'review/start', {
      threadId: context.threadId,
      target: compact ? undefined : codexReviewTarget(args),
      delivery: compact ? undefined : 'inline',
    }),
  );
  if (compact) return { output: 'Conversation context compacted.', compacted: true };
  return { output: output || 'Review completed.', compacted: false };
}
