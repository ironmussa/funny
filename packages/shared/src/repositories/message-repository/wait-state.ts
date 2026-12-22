/**
 * Reconstructs why a `waiting` thread waits (question, plan or tool
 * permission) from its latest persisted tool calls.
 */

import { eq, desc } from 'drizzle-orm';
import { z } from 'zod';

import { parseStoredJson } from '../../json-validation.js';
import { shellCommandOfTool } from '../../tool-policy.js';
import type { RepoDeps } from '../deps.js';

const INTERACTIVE_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const PERMISSION_PENDING_OUTPUT =
  /(?:requested permissions? to (?:use|edit)|is a sensitive file|hasn't been granted|hasn't granted|not in the allowed tools list|hook error:.*(?:approval|permission)|denied this tool|Blocked by hook|Waiting for user approval)/i;

/** The command a stored call to a funny tool would run, or null for any other tool. */
function storedShellCommand(name: string, input: string | null): string | null {
  const parsed = input ? parseStoredJson(z.looseObject({}), input, 'tool input') : null;
  return shellCommandOfTool(name, parsed?.ok ? parsed.value : undefined);
}

export async function findPendingWaitState(deps: RepoDeps, threadId: string, status: string) {
  if (status !== 'waiting') return {};

  const { db, schema, dbAll } = deps;
  const latestToolCalls = await dbAll(
    db
      .select({
        id: schema.toolCalls.id,
        name: schema.toolCalls.name,
        input: schema.toolCalls.input,
        output: schema.toolCalls.output,
      })
      .from(schema.toolCalls)
      .innerJoin(schema.messages, eq(schema.toolCalls.messageId, schema.messages.id))
      .where(eq(schema.messages.threadId, threadId))
      .orderBy(desc(schema.messages.timestamp))
      .limit(25),
  );

  const pendingInteractive = latestToolCalls.find(
    (tc) => INTERACTIVE_TOOLS.has(tc.name) && !tc.output,
  );
  if (pendingInteractive?.name === 'AskUserQuestion') return { waitingReason: 'question' };
  if (pendingInteractive?.name === 'ExitPlanMode') return { waitingReason: 'plan' };

  const pendingPermission = latestToolCalls.find((tc) => {
    if (INTERACTIVE_TOOLS.has(tc.name)) return false;
    if (!tc.output) return true;
    return PERMISSION_PENDING_OUTPUT.test(tc.output);
  });
  if (!pendingPermission) return {};

  // A funny tool that runs a command is asked about as Bash, as on the live card.
  const command = storedShellCommand(pendingPermission.name, pendingPermission.input);
  return {
    waitingReason: 'permission',
    pendingPermission: {
      toolName: command === null ? pendingPermission.name : 'Bash',
      toolInput: command ?? pendingPermission.input,
    },
  };
}
