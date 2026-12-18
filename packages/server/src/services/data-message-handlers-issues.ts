/**
 * @domain subdomain: Agent Issues
 * @domain subdomain-type: supporting
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for the runner → server data messages of the `funny_issue_*`
 * tools (openspec project-orchestrator-tools), part of the dispatch table in
 * `data-message-handlers.ts`. `agentIssues` takes the actor, the project and
 * the repository from the thread's row and decides every refusal; a refusal
 * is an answer the agent reads, not a transport error.
 */
import { z } from 'zod';

import type { DataOperationHandlers } from './data-message-handler-types.js';

const MAX_TITLE = 256;
const MAX_BODY = 65_000;
const MAX_LABELS = 20;
const MAX_BLOCKERS = 20;

const labelList = z.array(z.string().trim().min(1).max(100)).max(MAX_LABELS);
const issueNumbers = z.array(z.number().int().positive()).max(MAX_BLOCKERS);

/** What `funny_issue_update` may change. */
const changesSchema = z
  .object({
    addLabels: labelList.optional(),
    removeLabels: labelList.optional(),
    addBlockers: issueNumbers.optional(),
    removeBlockers: issueNumbers.optional(),
    close: z
      .object({
        reason: z.enum(['completed', 'not_planned']),
        comment: z.string().trim().min(1).max(MAX_BODY),
      })
      .optional(),
    reopen: z.boolean().optional(),
  })
  .strict();

const listState = z.enum(['open', 'closed', 'all']);

/** The thread and runner a request comes from. */
const requestOf = (threadId: string, runnerId: string, ownerId: string) => ({
  threadId,
  runnerId,
  runnerOwnerId: ownerId,
});

/** A check of the agent's input that failed, as an answer the agent reads. */
const invalid = <T extends string>(type: T, message: string) => ({
  type,
  error: 'refused',
  message,
});

export const ISSUE_DATA_HANDLERS = {
  'data:issue_list': async ({ runnerId, ownerId, input }) => {
    const type = 'data:issue_list_response' as const;
    const state = listState.safeParse(input.state || 'open');
    if (!state.success) return invalid(type, 'state must be open, closed or all.');
    const { agentIssues } = await import('./agent-issues/index.js');
    const listed = await agentIssues().list(requestOf(input.threadId, runnerId, ownerId), {
      state: state.data,
      ...(input.labels.length > 0 && { labels: input.labels }),
      ...(input.cursor && { cursor: input.cursor }),
      ...(input.limit > 0 && { limit: input.limit }),
    });
    return listed.isOk()
      ? { type, ...listed.value }
      : { type, error: listed.error.kind, message: listed.error.message };
  },
  'data:issue_read': async ({ runnerId, ownerId, input }) => {
    const type = 'data:issue_read_response' as const;
    if (input.issueNumber <= 0) return invalid(type, 'issueNumber must be a positive number.');
    const { agentIssues } = await import('./agent-issues/index.js');
    const read = await agentIssues().read(
      requestOf(input.threadId, runnerId, ownerId),
      input.issueNumber,
    );
    return read.isOk()
      ? { type, issue: read.value }
      : { type, error: read.error.kind, message: read.error.message };
  },
  'data:issue_create': async ({ runnerId, ownerId, input }) => {
    const type = 'data:issue_create_response' as const;
    const title = input.title.trim();
    if (!title || title.length > MAX_TITLE) {
      return invalid(type, `The title must have 1 to ${MAX_TITLE} characters.`);
    }
    if (input.body.length > MAX_BODY)
      return invalid(type, `The body is longer than ${MAX_BODY} characters.`);
    const labels = labelList.safeParse(input.labels);
    if (!labels.success)
      return invalid(type, `At most ${MAX_LABELS} labels, each 1 to 100 characters.`);
    if (input.findingId) {
      return invalid(type, 'Opening an issue from a finding is not available on this server yet.');
    }
    const { agentIssues } = await import('./agent-issues/index.js');
    const created = await agentIssues().create(requestOf(input.threadId, runnerId, ownerId), {
      title,
      body: input.body,
      labels: labels.data,
    });
    return created.isOk()
      ? { type, ...created.value }
      : { type, error: created.error.kind, message: created.error.message };
  },
  'data:issue_comment': async ({ runnerId, ownerId, input }) => {
    const type = 'data:issue_comment_response' as const;
    if (input.issueNumber <= 0) return invalid(type, 'issueNumber must be a positive number.');
    const body = input.body.trim();
    if (!body || body.length > MAX_BODY) {
      return invalid(type, `The comment must have 1 to ${MAX_BODY} characters.`);
    }
    const { agentIssues } = await import('./agent-issues/index.js');
    const commented = await agentIssues().comment(
      requestOf(input.threadId, runnerId, ownerId),
      input.issueNumber,
      body,
    );
    return commented.isOk()
      ? { type, ...commented.value }
      : { type, error: commented.error.kind, message: commented.error.message };
  },
  'data:issue_update': async ({ runnerId, ownerId, input }) => {
    const type = 'data:issue_update_response' as const;
    if (input.issueNumber <= 0) return invalid(type, 'issueNumber must be a positive number.');
    const changes = changesSchema.safeParse(input.changes);
    if (!changes.success) {
      return invalid(
        type,
        `The changes are not valid: ${changes.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
      );
    }
    const { agentIssues } = await import('./agent-issues/index.js');
    const updated = await agentIssues().update(
      requestOf(input.threadId, runnerId, ownerId),
      input.issueNumber,
      changes.data,
    );
    return updated.isOk()
      ? { type, ...updated.value }
      : { type, error: updated.error.kind, message: updated.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
