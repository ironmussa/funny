/**
 * Mounts the `@funny/api` tRPC router at `/api/trpc/*` (openspec change
 * adopt-trpc-browser-api). Register it after the session middleware and before
 * the runner proxy catch-all, so procedure calls get the same CORS, CSRF,
 * rate-limit and auth handling as REST and never reach a runner.
 */

import { appRouter, TRPC_PATH, type ApiPorts } from '@funny/api';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import type { Context, Hono } from 'hono';

import { log } from '../lib/logger.js';
import type { ServerEnv } from '../lib/types.js';
import { createActivitiesPort } from './ports/activities.js';
import { artifactsPort } from './ports/artifacts.js';
import { authzPort } from './ports/authz.js';
import { automationsPort } from './ports/automations.js';
import { jobsPort, watchersPort } from './ports/background.js';
import { createCodeToursPort } from './ports/code-tours.js';
import { designsPort } from './ports/designs.js';
import { factoryPort } from './ports/factory.js';
import { createGithubAppPort, defaultGithubAppDeps } from './ports/github-app.js';
import { createGithubConnectionPort, defaultGithubConnect } from './ports/github-connection.js';
import { analyticsPort, pushPort } from './ports/insights.js';
import { mcpConnectionsPort } from './ports/mcp-connections.js';
import { personalTokensPort } from './ports/personal-tokens.js';
import { pipelinesPort } from './ports/pipelines.js';
import { profilePort } from './ports/profile.js';
import { createProjectRunnersPort } from './ports/project-runners.js';
import { projectSecretsPort } from './ports/project-secrets.js';
import { createProjectsPort } from './ports/projects.js';
import { createPulsePort } from './ports/pulse.js';
import { runnersPort } from './ports/runners.js';
import { sandboxesPort } from './ports/sandboxes.js';
import { secretRequestsPort } from './ports/secret-requests.js';
import { settingsPort } from './ports/settings.js';
import { spawnRequestsPort } from './ports/spawn-requests.js';
import { storageCleanupPort } from './ports/storage-cleanup.js';
import { threadAccessPort } from './ports/thread-access.js';
import { threadMessagesPort } from './ports/thread-messages.js';
import { createThreadsPort } from './ports/threads.js';
import { uiStatePort } from './ports/ui-state.js';
import { workflowRunsPort } from './ports/workflow-runs.js';

/**
 * The server's ports for one request: writes broadcast through the request's
 * event sink, and project runner changes stop agents through its runner ports.
 */
function serverPorts(c: Context<ServerEnv>): ApiPorts {
  // A test's bare `app.request()` has no bindings.
  const { browserEvents, runnerRequests: requests, runnerPresence: presence } = c.env ?? {};
  const runner = { requests, presence };
  const connectedRunner = requests ? { requests, presence } : undefined;
  const origin = c.req.header('origin');
  return {
    automations: automationsPort,
    pipelines: pipelinesPort,
    threads: createThreadsPort(browserEvents, { runnerPorts: connectedRunner }),
    threadMessages: threadMessagesPort,
    profile: profilePort,
    settings: settingsPort,
    watchers: watchersPort,
    jobs: jobsPort,
    activities: createActivitiesPort(presence),
    designs: designsPort,
    analytics: analyticsPort,
    push: pushPort,
    projects: createProjectsPort(c.get('organizationName'), browserEvents),
    runners: runnersPort,
    githubApp: createGithubAppPort(defaultGithubAppDeps(runner), origin),
    githubConnection: createGithubConnectionPort(defaultGithubConnect(runner), origin),
    personalTokens: personalTokensPort,
    sandboxes: sandboxesPort,
    uiState: uiStatePort,
    artifacts: artifactsPort,
    codeTours: createCodeToursPort(connectedRunner),
    projectRunners: createProjectRunnersPort(runner),
    factory: factoryPort,
    projectSecrets: projectSecretsPort,
    mcpConnections: mcpConnectionsPort,
    secretRequests: secretRequestsPort,
    spawnRequests: spawnRequestsPort,
    storageCleanup: storageCleanupPort,
    workflowRuns: workflowRunsPort,
    pulse: createPulsePort(connectedRunner, browserEvents),
    threadAccess: threadAccessPort,
    authz: authzPort,
  };
}

const ENDPOINT = `/api${TRPC_PATH}`;

export function mountTrpc(
  app: Hono<ServerEnv>,
  portsFor: (c: Context<ServerEnv>) => ApiPorts = serverPorts,
): void {
  app.all(`${ENDPOINT}/*`, (c) =>
    fetchRequestHandler({
      endpoint: ENDPOINT,
      req: c.req.raw,
      router: appRouter,
      createContext: () => ({
        userId: c.get('userId') || null,
        userRole: c.get('userId') ? (c.get('userRole') ?? null) : null,
        organizationId: c.get('organizationId') ?? null,
        ports: portsFor(c),
      }),
      onError: ({ error, path }) => {
        if (error.code !== 'INTERNAL_SERVER_ERROR') return;
        log.error('tRPC procedure failed', {
          namespace: 'trpc',
          path,
          error: error.cause?.message ?? error.message,
          stack: error.cause?.stack,
        });
      },
    }),
  );
}
