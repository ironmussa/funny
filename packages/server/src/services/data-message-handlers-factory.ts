/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: handler
 * @domain layer: application
 *
 * Executors for the runner → server data messages of the `funny_factory_*`
 * tools (openspec factory-agent-tools), part of the dispatch table in
 * `data-message-handlers.ts`. `factoryAgentTools` takes the actor and the
 * project from the thread's row and decides every refusal; a refusal is an
 * answer the agent reads, not a transport error.
 */

import type { DataOperationHandlers } from './data-message-handler-types.js';

export const FACTORY_DATA_HANDLERS = {
  'data:factory_list_runs': async ({ runnerId, ownerId, input }) => {
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const listed = await factoryAgentTools.listRuns({
      threadId: String(input.threadId),
      runnerId,
      runnerOwnerId: ownerId,
    });
    return listed.isOk()
      ? { type: 'data:factory_list_runs_response', ...listed.value }
      : {
          type: 'data:factory_list_runs_response',
          error: listed.error.kind,
          message: listed.error.message,
        };
  },
  'data:factory_status': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_status_response';
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const status = await factoryAgentTools.status({
      threadId: String(input.threadId),
      runnerId,
      runnerOwnerId: ownerId,
    });
    return status.isOk()
      ? { type, ...status.value }
      : { type, error: status.error.kind, message: status.error.message };
  },
  'data:factory_control_run': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_control_run_response';
    const { isAgentRunControl, AGENT_RUN_CONTROLS } = await import('./factory/engine/index.js');
    const action = isAgentRunControl(input.action) ? input.action : null;
    if (!action) {
      return {
        type,
        error: 'refused',
        message: `The action must be one of: ${AGENT_RUN_CONTROLS.join(', ')}.`,
      };
    }
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const controlled = await factoryAgentTools.controlRun(
      { threadId: String(input.threadId), runnerId, runnerOwnerId: ownerId },
      action,
      String(input.runId),
      input.reason ? String(input.reason) : undefined,
    );
    return controlled.isOk()
      ? { type, run: controlled.value }
      : { type, error: controlled.error.kind, message: controlled.error.message };
  },
  'data:factory_get_run': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_get_run_response';
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const got = await factoryAgentTools.getRun(
      { threadId: String(input.threadId), runnerId, runnerOwnerId: ownerId },
      String(input.runId),
    );
    return got.isOk()
      ? { type, run: got.value }
      : { type, error: got.error.kind, message: got.error.message };
  },
  'data:factory_request_approval': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_request_approval_response';
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const asked = await factoryAgentTools.requestApproval(
      { threadId: String(input.threadId), runnerId, runnerOwnerId: ownerId },
      String(input.runId),
    );
    return asked.isOk()
      ? { type, ...asked.value }
      : { type, error: asked.error.kind, message: asked.error.message };
  },
  // Issues of the project's repository sent to the owner's factory, as the
  // Issues tab's send does (funny_factory_send_issues).
  'data:factory_submit_issues': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_submit_issues_response';
    const { factoryAgentTools } = await import('../trpc/ports/factory.js');
    const sent = await factoryAgentTools.sendIssues(
      { threadId: input.threadId, runnerId, runnerOwnerId: ownerId },
      { issueNumbers: input.issueNumbers, ...(input.flowName && { flowName: input.flowName }) },
    );
    return sent.isOk()
      ? { type, ...sent.value }
      : { type, error: sent.error.kind, message: sent.error.message };
  },
  // What the thread implementing a run noticed outside its ticket
  // (funny_factory_report_finding); the run comes from the thread's row.
  'data:factory_report_finding': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_report_finding_response' as const;
    const { liveFindingTools } = await import('./factory/engine/index.js');
    const reported = await liveFindingTools().report(
      { threadId: input.threadId, runnerId, runnerOwnerId: ownerId },
      { kind: input.kind, title: input.title, detail: input.detail, paths: input.paths },
    );
    return reported.isOk()
      ? { type, finding: reported.value }
      : { type, error: reported.error.kind, message: reported.error.message };
  },
  'data:factory_dismiss_finding': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_dismiss_finding_response' as const;
    const reason = input.reason.trim();
    if (!reason || reason.length > 300) {
      return {
        type,
        error: 'refused',
        message: 'A dismissal needs a reason of 1 to 300 characters.',
      };
    }
    const { liveFindingTools } = await import('./factory/engine/index.js');
    const dismissed = await liveFindingTools().dismissByAgent(
      { threadId: input.threadId, runnerId, runnerOwnerId: ownerId },
      input.findingId,
      reason,
    );
    return dismissed.isOk()
      ? { type, finding: dismissed.value }
      : { type, error: dismissed.error.kind, message: dismissed.error.message };
  },
  // The thread follows its owner's runs (funny_factory_subscribe): the
  // watcher's tick wakes it with their events.
  'data:factory_subscribe': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_subscribe_response' as const;
    const { liveRunWakeTools } = await import('./factory/engine/index.js');
    const subscribed = await (
      await liveRunWakeTools()
    ).subscribe(
      { threadId: input.threadId, runnerId, runnerOwnerId: ownerId },
      {
        ...(input.runIds.length > 0 && { runIds: input.runIds }),
        ...(input.hours > 0 && { hours: input.hours }),
        ...(input.wakes > 0 && { wakes: input.wakes }),
      },
    );
    return subscribed.isOk()
      ? { type, ...subscribed.value }
      : { type, error: subscribed.error.kind, message: subscribed.error.message };
  },
  'data:factory_unsubscribe': async ({ runnerId, ownerId, input }) => {
    const type = 'data:factory_unsubscribe_response' as const;
    const { liveRunWakeTools } = await import('./factory/engine/index.js');
    const ended = await (
      await liveRunWakeTools()
    ).unsubscribe({ threadId: input.threadId, runnerId, runnerOwnerId: ownerId });
    return ended.isOk()
      ? { type, ...ended.value }
      : { type, error: ended.error.kind, message: ended.error.message };
  },
} satisfies Partial<DataOperationHandlers>;
