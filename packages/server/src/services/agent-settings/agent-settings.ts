/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * An agent reads its owner's funny settings for its thread's project
 * (`funny_settings_get`, data operation `data:get_settings`). Read only: there
 * is no path from here to a write.
 *
 * Every decision is the server's, from the stored thread:
 *
 * - the owner and the project are the thread's, never the model's;
 * - the rule is the other owner tools' (`ownerToolAccess`): no sandbox,
 *   read-only, scratch or factory thread. A thread shared for steering, or
 *   whose line has one that is, is refused as a write would be: the settings
 *   are the owner's private data, and a sharee reads what the agent reads;
 * - the answer is parsed through `agentSettingsSchema`, so a field a source
 *   returns by mistake never leaves the server.
 */

import { agentSettingsSchema, type AgentSettings } from '@funny/shared/contracts/agent-settings';
import { err, ok, type Result } from 'neverthrow';

import { log } from '../../lib/logger.js';
import type { OwnerToolWords, ToolThread } from '../factory/engine/index.js';

export const SETTINGS_TOOL_WORDS: OwnerToolWords = {
  tools: "The owner's settings",
  factoryThread: "A thread the factory started cannot read its owner's settings.",
  steerShared:
    "This thread is shared for steering, so its agent cannot read its owner's private settings.",
};

export interface AgentSettingsRequest {
  threadId: string;
  runnerId: string;
  /** The asking runner's owner, from the runner's session. */
  runnerOwnerId: string;
}

export interface AgentSettingsError {
  kind: 'refused' | 'not-found' | 'storage';
  message: string;
}

export interface AgentSettingsDeps {
  loadThread(threadId: string): Promise<ToolThread | null>;
  hasSteerShare(threadId: string): Promise<boolean>;
  sandboxThreadOfRunner(runnerId: string): Promise<string | null>;
  /** The owner tools' decision (`ownerToolAccess`), worded for the settings. */
  access(
    thread: ToolThread | null,
    facts: { runnerOwnerId: string; sandboxRunner: boolean; steerShared: boolean },
  ): string | null;
  canView(userId: string, projectId: string): Promise<boolean>;
  /** The owner's settings for the project, or null when the project is gone. */
  read(userId: string, projectId: string): Promise<AgentSettings | null>;
}

const refused = (message: string) => err<never, AgentSettingsError>({ kind: 'refused', message });
const NOT_FOUND: AgentSettingsError = { kind: 'not-found', message: 'Project not found.' };

export function createAgentSettings(deps: AgentSettingsDeps) {
  const answer = async (
    request: AgentSettingsRequest,
  ): Promise<Result<AgentSettings, AgentSettingsError>> => {
    const [thread, boundThread, steerShared] = await Promise.all([
      deps.loadThread(request.threadId),
      deps.sandboxThreadOfRunner(request.runnerId),
      deps.hasSteerShare(request.threadId),
    ]);
    const reason = deps.access(thread, {
      runnerOwnerId: request.runnerOwnerId,
      sandboxRunner: boundThread !== null,
      steerShared,
    });
    if (reason) return refused(reason);
    if (!thread?.projectId) return err(NOT_FOUND);
    if (!(await deps.canView(thread.userId, thread.projectId))) return err(NOT_FOUND);
    const settings = await deps.read(thread.userId, thread.projectId);
    if (!settings) return err(NOT_FOUND);
    log.info('Settings read by an agent', {
      namespace: 'agent-settings',
      threadId: thread.id,
      projectId: thread.projectId,
    });
    return ok(agentSettingsSchema.parse(settings));
  };

  return async function getSettings(
    request: AgentSettingsRequest,
  ): Promise<Result<AgentSettings, AgentSettingsError>> {
    try {
      return await answer(request);
    } catch (error) {
      // The cause goes to the log only: a database error quotes the query.
      log.error('Could not read the settings for an agent', {
        namespace: 'agent-settings',
        threadId: request.threadId,
        error: String(error),
      });
      return err({ kind: 'storage', message: 'The settings could not be read.' });
    }
  };
}
