/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * The run wake from the `funny` MCP server (openspec
 * project-orchestrator-tools, D7): a thread follows its owner's factory runs
 * and the server wakes it with their events. The runner only carries the
 * request; `threadId` comes from the spawn's grant.
 */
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

/** What subscribing answers. */
const subscribeAnswer = z.object({
  runs: z.union([z.literal('all'), z.array(z.string())]).catch('all'),
  wakes: z.number().catch(0),
  expiresAt: z.string().catch(''),
  alreadyWaiting: z
    .array(z.object({ runId: z.string(), issueNumber: z.number().nullable(), state: z.string() }))
    .catch([]),
});

/** The fields of a server answer that say whether it refused. */
const serverAnswer = z
  .object({
    error: z.string().optional().catch('refused'),
    message: z.string().optional().catch(undefined),
  })
  .nullable()
  .catch(null);

type WakePayload = { [field: string]: string[] | number };

export function runWakeToolDefinitions(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition[] {
  const { threadId } = ctx;
  const ask = async (
    type: DataOperationName,
    payload: WakePayload,
    fallback: string,
  ): Promise<{ response: any; error: AgentToolResult | null }> => {
    try {
      const response = await request(type, { ...payload, threadId });
      const answer = serverAnswer.parse(response);
      return {
        response,
        error: answer && !answer.error ? null : text(answer?.message ?? fallback, true),
      };
    } catch (error) {
      log.warn('Run wake tool request failed', {
        namespace: 'agent',
        threadId,
        type,
        error: error instanceof Error ? error.message : String(error),
      });
      return { response: null, error: text(fallback, true) };
    }
  };
  return [
    {
      name: 'funny_factory_subscribe',
      description:
        "Follow the thread owner's factory runs in THIS project: funny wakes this thread " +
        'with a follow-up when a run ends (merged, no change, failed, stopped), starts ' +
        'waiting for a person, opens a gate, or its implementing agent reports a finding. ' +
        'Events that happen while you work arrive together after your turn. Subscribing ' +
        'again replaces the subscription. The answer lists the runs that already wait for ' +
        'a person (no wake will say so). Use it instead of checking with funny_watch.',
      schema: {
        runIds: z
          .array(z.string().min(1))
          .max(50)
          .optional()
          .describe('Only these runs (ids as funny_factory_runs prints them). Omit for every run.'),
        hours: z
          .number()
          .positive()
          .max(168)
          .optional()
          .describe('How long it lasts. Default 24, at most 168.'),
        wakes: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe('How many times it may wake this thread. Default 50, at most 200.'),
      },
      run: async (args) => {
        const { response, error } = await ask(
          'data:factory_subscribe',
          { runIds: args.runIds ?? [], hours: args.hours ?? 0, wakes: args.wakes ?? 0 },
          'Could not subscribe to the factory runs.',
        );
        log.info('funny_factory_subscribe', { namespace: 'agent', threadId, refused: !!error });
        if (error) return error;
        const answer = subscribeAnswer.parse(response ?? {});
        const lines = [
          `Subscribed to ${answer.runs === 'all' ? 'every run' : `runs ${answer.runs.join(', ')}`} ` +
            `until ${answer.expiresAt}, for at most ${answer.wakes} wake(s).`,
        ];
        if (answer.alreadyWaiting.length > 0) {
          lines.push('Already waiting for a person (no wake will say so):');
          for (const run of answer.alreadyWaiting) {
            const issue = run.issueNumber === null ? '' : ` (#${run.issueNumber})`;
            lines.push(`  • run ${run.runId}${issue}: ${run.state}`);
          }
        }
        return text(lines.join('\n'));
      },
    },
    {
      name: 'funny_factory_unsubscribe',
      description: "Stop following the factory's runs: no further wake reaches this thread.",
      schema: {},
      run: async () => {
        const { response, error } = await ask(
          'data:factory_unsubscribe',
          {},
          'Could not end the subscription.',
        );
        if (error) return error;
        return text(
          response?.ended ? 'The subscription ended.' : 'This thread had no subscription.',
        );
      },
    },
  ];
}
