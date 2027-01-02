/**
 * `@funny/api` — the tRPC router for the operations the central server answers
 * itself (openspec change `adopt-trpc-browser-api`).
 *
 * Clients import only `type AppRouter` from this entry (a value import would run
 * `initTRPC` in the browser, which throws) and `TRPC_PATH` from `@funny/api/path`
 * (`fitness:trpc-api`). The server mounts `appRouter` with a
 * context whose `ports` it implements. This package may import only browser-safe
 * `@funny/shared` modules, `@trpc/server`, `zod` and `neverthrow`
 * (`scripts/fitness/check-trpc-api.ts`).
 */

import { activitiesRouter } from './routers/activities.js';
import { artifactsRouter } from './routers/artifacts.js';
import { automationsRouter } from './routers/automations.js';
import { jobsRouter, watchersRouter } from './routers/background.js';
import { codeToursRouter } from './routers/code-tours.js';
import { designsRouter } from './routers/designs.js';
import { factoryRouter } from './routers/factory.js';
import { githubAppRouter } from './routers/github-app.js';
import { githubConnectionRouter } from './routers/github-connection.js';
import { analyticsRouter, pushRouter } from './routers/insights.js';
import { mcpConnectionsRouter } from './routers/mcp-connections.js';
import { personalTokensRouter } from './routers/personal-tokens.js';
import { pipelinesRouter } from './routers/pipelines.js';
import { profileRouter } from './routers/profile.js';
import { projectSecretsRouter } from './routers/project-secrets.js';
import { projectsRouter } from './routers/projects.js';
import { pulseRouter } from './routers/pulse.js';
import { projectRunnersRouter, runnersRouter } from './routers/runners.js';
import { sandboxesRouter } from './routers/sandboxes.js';
import { secretRequestsRouter } from './routers/secret-requests.js';
import { settingsRouter } from './routers/settings.js';
import { spawnRequestsRouter } from './routers/spawn-requests.js';
import { storageCleanupRouter } from './routers/storage-cleanup.js';
import { threadMessagesRouter } from './routers/thread-messages.js';
import { threadsRouter } from './routers/threads.js';
import { uiStateRouter } from './routers/ui-state.js';
import { workflowRunsRouter } from './routers/workflow-runs.js';
import { router } from './trpc.js';

export const appRouter = router({
  automations: automationsRouter,
  pipelines: pipelinesRouter,
  threads: threadsRouter,
  threadMessages: threadMessagesRouter,
  profile: profileRouter,
  settings: settingsRouter,
  watchers: watchersRouter,
  jobs: jobsRouter,
  activities: activitiesRouter,
  designs: designsRouter,
  analytics: analyticsRouter,
  push: pushRouter,
  projects: projectsRouter,
  runners: runnersRouter,
  projectRunners: projectRunnersRouter,
  githubApp: githubAppRouter,
  githubConnection: githubConnectionRouter,
  personalTokens: personalTokensRouter,
  sandboxes: sandboxesRouter,
  uiState: uiStateRouter,
  factory: factoryRouter,
  projectSecrets: projectSecretsRouter,
  secretRequests: secretRequestsRouter,
  spawnRequests: spawnRequestsRouter,
  mcpConnections: mcpConnectionsRouter,
  artifacts: artifactsRouter,
  codeTours: codeToursRouter,
  storageCleanup: storageCleanupRouter,
  workflowRuns: workflowRunsRouter,
  pulse: pulseRouter,
});

export type AppRouter = typeof appRouter;

export { TRPC_PATH } from './path.js';

export {
  ApiFailureCause,
  codeForStatus,
  failure,
  failureFromDomainError,
  unwrap,
} from './failure.js';
export type { ApiFailure } from './failure.js';
export type {
  ActivitiesPort,
  AnalyticsPort,
  ApiCaller,
  ApiPorts,
  AuthzPort,
  AutomationsPort,
  DesignsPort,
  FactoryPort,
  GithubAppPort,
  GithubConnectionPort,
  JobsPort,
  McpConnectionsPort,
  PersonalTokensPort,
  PulsePort,
  SandboxesPort,
  UiStatePort,
  ArtifactsPort,
  CodeToursPort,
  PipelinesPort,
  ProfilePort,
  ProjectCommand,
  ProjectRunnersPort,
  ProjectSecretsPort,
  SecretRequestsPort,
  SpawnRequestsPort,
  ThreadMessagesPort,
  ProjectsPort,
  PortResult,
  PushPort,
  RunnerCaller,
  RunnersPort,
  WorkflowRunsPort,
  SettingsPort,
  StorageCleanupPort,
  ThreadAccessLevel,
  ThreadAccessPort,
  ThreadsPort,
  WatchersPort,
} from './ports.js';
export type { ApiContext } from './trpc.js';
