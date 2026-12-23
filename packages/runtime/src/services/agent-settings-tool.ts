/**
 * @domain subdomain: Thread Management
 * @domain subdomain-type: supporting
 * @domain type: adapter
 * @domain layer: application
 *
 * `funny_settings_get` of the `funny` MCP server: the thread owner's funny
 * settings for the thread's project, read only. The runner only carries the
 * request: the server takes the owner and the project from the thread's row,
 * decides every refusal and answers an allowlist in which a credential is only
 * configured or not (`agentSettingsSchema`).
 */

import { agentSettingsSchema, type AgentSettings } from '@funny/shared/contracts/agent-settings';
import { z } from 'zod';

import { log } from '../lib/logger.js';
import type { AgentToolContext, AgentToolDefinition, AgentToolResult } from './agent-mcp-http.js';
import { sendRemoteData } from './remote-data-channel.js';
import type { RemoteDataRequest } from './remote-thread-data-client.js';

const result = (text: string, isError = false): AgentToolResult => ({
  content: [{ type: 'text', text }],
  ...(isError && { isError: true }),
});

const UNREADABLE = 'Could not read the settings.';
const refusalSchema = z.object({ error: z.string(), message: z.string() });
const answerSchema = z.object({ settings: agentSettingsSchema });

const GITHUB_ACCESS_TEXT = {
  write: 'installed on the repository, write access',
  read: 'installed on the repository, read access only',
  'no-access':
    'the owner has no GitHub connection or token, or it does not reach the repository (whether the App is installed was not checked)',
  'not-reachable':
    "the owner's GitHub connection cannot see the repository: the App is not installed on it, or the owner has no access to it",
  'not-installed': 'connected, but not installed on the repository',
  'not-configured': 'no GitHub App is connected to this funny server',
  'repository-unknown':
    "the project's repository could not be told (its runner is offline, or its remote is not on GitHub)",
  unknown: 'GitHub could not be asked',
} satisfies Record<AgentSettings['githubApp']['access'], string>;

const yesNo = (value: boolean) => (value ? 'configured' : 'not configured');
const orDefault = (value: string | null) => value ?? '(funny default)';

function connectionText(connection: AgentSettings['sandbox']['connection']): string {
  if (!connection) return 'none chosen for this project';
  if (connection.status === 'missing') return 'the chosen connection no longer exists';
  const state =
    connection.status === 'ready' ? '' : ', UNUSABLE: its stored credential cannot be read';
  return `"${connection.label}" (${connection.provider})${state}; size ${connection.size ?? '(default)'}, variant ${connection.variant}`;
}

function describeSettings({
  project,
  sandbox,
  credentials,
  githubApp,
  factory,
}: AgentSettings): string {
  const connections = sandbox.connections.map(
    (c) => `"${c.label}" (${c.provider}, last checked ${c.lastValidatedAt ?? 'never'})`,
  );
  return [
    `Project "${project.name}"`,
    `- new threads run in: ${orDefault(project.newThreadMode)}`,
    `- provider: ${orDefault(project.provider)}`,
    `- model: ${orDefault(project.model)}`,
    `- effort: ${orDefault(project.effort)}`,
    `- permission mode: ${orDefault(project.permissionMode)}`,
    '',
    'Sandbox',
    `- connection: ${connectionText(sandbox.connection)}`,
    `- the owner's connections: ${connections.join(', ') || 'none'}`,
    `- can start: ${sandbox.unavailable === null ? 'nothing on the server prevents it' : `no. ${sandbox.unavailable}`}`,
    `- issue factory runs in it: ${sandbox.factorySandbox ? 'yes' : 'no'}`,
    '',
    'Credentials (never their values)',
    `- Claude for sandboxes: ${yesNo(credentials.claudeForSandboxes)}`,
    `- GitHub connection or token: ${yesNo(credentials.github)}`,
    ...credentials.providers.map(({ id, configured }) => `- ${id}: ${yesNo(configured)}`),
    '',
    `GitHub App: ${GITHUB_ACCESS_TEXT[githubApp.access]}`,
    `Issue factory: ${factory.enabled ? 'on' : 'off'}${factory.flow ? `, flow ${factory.flow}` : ''}`,
  ].join('\n');
}

export function settingsToolDefinition(
  ctx: AgentToolContext,
  request: RemoteDataRequest = sendRemoteData,
): AgentToolDefinition {
  return {
    name: 'funny_settings_get',
    description:
      "Read the thread owner's funny settings for THIS project: thread defaults, the sandbox " +
      'connection and whether sandboxes can start, which credentials are configured (never ' +
      'their values), the GitHub App and the issue factory. Read only. Use it before asking ' +
      'the user whether something is set up.',
    schema: {},
    run: async () => {
      let response: unknown;
      try {
        // The thread is the grant's; the server takes the owner and project from its row.
        response = await request('data:get_settings', { threadId: ctx.threadId });
      } catch (error) {
        log.warn('funny_settings_get failed', {
          namespace: 'agent-settings-tool',
          threadId: ctx.threadId,
          error: String(error),
        });
        return result(UNREADABLE, true);
      }
      const refusal = refusalSchema.safeParse(response);
      log.info('funny_settings_get', {
        namespace: 'agent-settings-tool',
        threadId: ctx.threadId,
        refused: refusal.success,
      });
      if (refusal.success) return result(refusal.data.message, true);
      const answer = answerSchema.safeParse(response);
      return answer.success
        ? result(describeSettings(answer.data.settings))
        : result(UNREADABLE, true);
    },
  };
}
