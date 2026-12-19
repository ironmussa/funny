/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * A factory run's findings from the `funny` MCP server (openspec
 * project-orchestrator-tools, D8): the thread implementing a run reports what
 * it noticed outside its ticket, and an owner's thread dismisses one. The
 * runner only carries the request: the server finds the run from the thread's
 * row and decides every refusal. `threadId` comes from the spawn's grant.
 */
import { FACTORY_FINDING_KINDS } from '@funny/shared/contracts/factory-findings';
import type { DataOperationName } from '@funny/shared/runner-data-operations';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

const text = (value: string, isError = false): AgentToolResult => ({
  content: [{ type: 'text' as const, text: value }],
  ...(isError && { isError: true }),
});

/** The fields of a server answer that say whether it refused. */
const serverAnswer = z
  .object({
    error: z.string().optional().catch('refused'),
    message: z.string().optional().catch(undefined),
    finding: z.object({ id: z.string() }).optional().catch(undefined),
  })
  .nullable()
  .catch(null);

type FindingPayload = { [field: string]: string | string[] };

/** Sends one finding message for this thread; a refusal or a lost connection is a tool error. */
async function ask(
  ctx: AgentToolContext,
  request: RemoteDataRequest,
  type: DataOperationName,
  payload: FindingPayload,
  fallback: string,
): Promise<{ findingId: string | null; error: AgentToolResult | null }> {
  try {
    // threadId from the closure; nothing the model sent can replace it.
    const answer = serverAnswer.parse(await request(type, { ...payload, threadId: ctx.threadId }));
    if (answer && !answer.error) return { findingId: answer.finding?.id ?? null, error: null };
    return { findingId: null, error: text(answer?.message ?? fallback, true) };
  } catch (error) {
    log.warn('Finding tool request failed', {
      namespace: 'agent',
      threadId: ctx.threadId,
      type,
      error: error instanceof Error ? error.message : String(error),
    });
    return { findingId: null, error: text(fallback, true) };
  }
}

/** Listed only to the thread implementing a factory run (`findingReports`). */
export function reportFindingToolDefinition(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition {
  return {
    name: 'funny_factory_report_finding',
    description:
      'Report something you noticed OUTSIDE your task that needs work: a bug elsewhere ' +
      '(bug), a flaky test (flaky-test), debt (debt), or a follow-up the task did not ask ' +
      'for (follow-up). Do not fix it: report it, then keep working on your task. It is ' +
      'recorded on your factory run, where a person or an orchestrator decides whether it ' +
      'becomes an issue. It changes nothing about your run. At most 10 per run.',
    schema: {
      kind: z.enum(FACTORY_FINDING_KINDS),
      title: z.string().min(1).max(120).describe('One line.'),
      detail: z
        .string()
        .max(2000)
        .optional()
        .describe('What you saw, where, and how to reproduce it.'),
      paths: z.array(z.string().min(1).max(512)).max(10).optional().describe('Files involved.'),
    },
    run: async (args) => {
      const { findingId, error } = await ask(
        ctx,
        request,
        'data:factory_report_finding',
        {
          kind: args.kind,
          title: args.title,
          detail: args.detail ?? '',
          paths: args.paths ?? [],
        },
        'Could not report the finding.',
      );
      log.info('funny_factory_report_finding', {
        namespace: 'agent',
        threadId: ctx.threadId,
        kind: args.kind,
        refused: !!error,
      });
      if (error) return error;
      return text(
        findingId
          ? `Recorded finding ${findingId} on your run. Keep working on your task.`
          : 'Recorded the finding on your run. Keep working on your task.',
      );
    },
  };
}

/** Listed with the factory tools: an owner's thread dismisses an open finding. */
export function dismissFindingToolDefinition(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition {
  return {
    name: 'funny_factory_dismiss_finding',
    description:
      "Dismiss an OPEN finding of one of the thread owner's factory runs, with the reason " +
      '(a duplicate, already tracked, not worth an issue). A dismissed finding opens no ' +
      'issue. It changes nothing about the run. Shows in the run view with the reason.',
    schema: {
      findingId: z.string().min(1).describe('The finding id, as funny_factory_run prints it.'),
      reason: z.string().min(1).max(300),
    },
    run: async (args) => {
      const { error } = await ask(
        ctx,
        request,
        'data:factory_dismiss_finding',
        { findingId: args.findingId, reason: args.reason },
        'Could not dismiss the finding.',
      );
      log.info('funny_factory_dismiss_finding', {
        namespace: 'agent',
        threadId: ctx.threadId,
        refused: !!error,
      });
      if (error) return error;
      return text(`Dismissed finding ${args.findingId}.`);
    },
  };
}
