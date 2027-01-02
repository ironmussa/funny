/**
 * What the procedures need from the server. The server implements these on
 * top of its repositories and services (`packages/server/src/trpc/ports/`);
 * this package only sees the shapes, so `AppRouter` never drags server
 * modules into a client's typecheck.
 *
 * Each method answers for one user and fails with the status its REST route
 * answers, so both paths behave the same while they coexist.
 */

import type {
  Activity,
  AgentExecutionProfileResponse,
  Automation,
  AutomationRun,
  Design,
  CreateAgentExecutionProfileRequest,
  InboxItem,
  Job,
  Pipeline,
  PaginatedMessages,
  PaginatedThreadsResponse,
  ProjectThreadListsResponse,
  PermissionMode,
  PipelineRun,
  Project,
  ProjectAgentProfileBindingResponse,
  RunTriageStatus,
  StartupCommand,
  Thread,
  ThreadStage,
  ThreadStatus,
  ThreadWithMessages,
  UpdateAgentExecutionProfileRequest,
  UpdateProfileRequest,
  UserProfile,
  Watcher,
} from '@funny/shared';
import type { Capability, Role } from '@funny/shared/auth/roles';
import type { RemovedActivities } from '@funny/shared/contracts/activities';
import type {
  AnalyticsOverview,
  AnalyticsOverviewQuery,
  AnalyticsTimeline,
  AnalyticsTimelineQuery,
} from '@funny/shared/contracts/analytics';
import type {
  ArtifactAnswersMarkdown,
  ArtifactDetail,
  ArtifactInfo,
  CreatedArtifact,
  CreatedArtifactLink,
  CreateFormArtifactBody,
} from '@funny/shared/contracts/artifacts';
import type {
  CheckTrial,
  CheckTrialRef,
  CreateAutomationRequest,
  RepoAutomations,
  TryCheckRequest,
  UpdateAutomationRequest,
} from '@funny/shared/contracts/automations';
import type {
  CodeTourDocument,
  CodeTourListItem,
  CodeTourProgress,
  CodeTourRecord,
  GenerateCodeTourInput,
  GeneratedCodeTourRun,
} from '@funny/shared/contracts/code-tour';
import type { CreateDesignBody } from '@funny/shared/contracts/designs';
import type {
  FactoryChangeKind,
  FactoryFlowDefinition,
  FactoryFlowOption,
  FactoryFlowSetupView,
  FactoryFlowValidation,
  FactoryQueueCiProposal,
  FactoryReadiness,
  FactoryRunRoute,
  FactoryIssueBlockers,
  FactoryIssuelessFlow,
  FactoryLane,
  FactoryQueueLane,
  FactoryLaneFinishResult,
  FactoryLaneSyncResult,
  FactoryQueueClearResult,
  FactoryQueueRun,
  FactoryApprovalRequest,
  FactoryReplacedPrClose,
  FactoryRetryResult,
  FactoryRun,
  FactorySettings,
  FactorySubmitResult,
  FactoryTrigger,
  SaveFactorySettingsInput,
} from '@funny/shared/contracts/factory';
import type {
  BenchmarkResultsInput,
  CancelBenchmarkRunInput,
  FactoryBenchmarkRunResults,
  StartBenchmarkSuiteInput,
} from '@funny/shared/contracts/factory-benchmarks';
import type { FactoryDefinableField } from '@funny/shared/contracts/factory-definition';
import type {
  DismissFindingInput,
  FactoryRunFinding,
} from '@funny/shared/contracts/factory-findings';
import type {
  AnswerFactoryGateInput,
  FactoryGateAnswer,
} from '@funny/shared/contracts/factory-gates';
import type {
  FactoryLaneBranchesResult,
  SetFactoryLaneBranchesInput,
} from '@funny/shared/contracts/factory-lane-branches';
import type { FactoryOutcomePeriod } from '@funny/shared/contracts/factory-outcome-periods';
import type {
  FactoryOutcomeSeriesResponse,
  FactoryOutcomesResponse,
  FactoryOutcomesSelection,
} from '@funny/shared/contracts/factory-outcomes';
import type {
  ConnectExistingGithubAppBody,
  GithubAppAccounts,
  GithubAppManifestStart,
  GithubAppStatus,
  StartGithubAppManifestBody,
} from '@funny/shared/contracts/github-app';
import type {
  CompleteGithubConnectionBody,
  GithubConnectionComplete,
  GithubConnectionStart,
  GithubConnectionStatus,
  StartGithubConnectionBody,
} from '@funny/shared/contracts/github-connection';
import type { JobListPage } from '@funny/shared/contracts/jobs';
import type { McpConnectionSummary } from '@funny/shared/contracts/mcp-connections';
import type {
  CreatedPersonalToken,
  CreatePersonalTokenBody,
  PersonalAccessTokenInfo,
} from '@funny/shared/contracts/personal-tokens';
import type {
  CreatePipelineRequest,
  UpdatePipelineRequest,
} from '@funny/shared/contracts/pipelines';
import type { ProfileResponse } from '@funny/shared/contracts/profile';
import type {
  ProjectSecretSummary,
  SetProjectSecretInput,
} from '@funny/shared/contracts/project-secrets';
import type {
  ListProjectsQuery,
  ProjectCommandBody,
  ProjectMemberEntry,
  ResolveProjectResponse,
  UpdateProjectBody,
} from '@funny/shared/contracts/projects';
import type { PushSubscriptionBody } from '@funny/shared/contracts/push';
import type {
  AssignRunnerProjectBody,
  UpdateProjectRunnerSettingsBody,
} from '@funny/shared/contracts/runners';
import type { ThreadSandboxSummary } from '@funny/shared/contracts/sandboxes';
import type { SecretRequestView } from '@funny/shared/contracts/secret-requests';
import type { SmtpSettingsRequest, SmtpSettingsResponse } from '@funny/shared/contracts/settings';
import type { SpawnRequestView } from '@funny/shared/contracts/spawn-requests';
import type {
  CleanupReport,
  ProjectWorktreeCleanup,
  StorageCleanupState,
  WorktreeCleanupPolicy,
} from '@funny/shared/contracts/storage-cleanup';
import type { ThreadMessage } from '@funny/shared/contracts/thread-messages';
import type {
  ArchivedThreadsResponse,
  MessageSearchResult,
  QueueSummary,
  ThreadContentSearchResult,
  ThreadPatchRequest,
  ThreadQuery,
  ToolCallOutputResponse,
} from '@funny/shared/contracts/threads';
import type { UiStatePatchBody, UiStateResponse } from '@funny/shared/contracts/ui-state';
import type {
  AnswerWorkflowApprovalInput,
  StartWorkflowRunInput,
  StartWorkflowRunResult,
  WorkflowApproval,
  WorkflowRunDetail,
  WorkflowRunSummary,
} from '@funny/shared/contracts/workflow-runs';
import type {
  EnrollmentInfo,
  ProjectRunnerSettingsResponse,
  RunnerInfo,
  RunnerProjectAssignment,
} from '@funny/shared/runner-protocol';
import type { Result } from 'neverthrow';

import type { ApiFailure } from './failure.js';

export type PortResult<T> = Promise<Result<T, ApiFailure>>;

type Ok = { ok: true };

export interface AutomationsPort {
  inbox(
    userId: string,
    query: { projectId?: string; triageStatus?: string },
  ): PortResult<InboxItem[]>;
  list(userId: string, query: { projectId?: string }): PortResult<Automation[]>;
  /** What the project's repository defines, for a member who sees the project. */
  repository(userId: string, query: { projectId: string }): PortResult<RepoAutomations>;
  /** Read the repository now; needs `steer`. */
  checkRepository(userId: string, query: { projectId: string }): PortResult<RepoAutomations>;
  /** Turn a definition on as the caller, approving the check it was shown with. */
  turnOn(userId: string, input: { id: string; checkVersion: string }): PortResult<Automation>;
  turnOff(userId: string, id: string): PortResult<Ok>;
  /** Offer the caller's automation as a file of the repository: its pull request. */
  saveToRepository(
    userId: string,
    input: { id: string; definitionId: string },
  ): PortResult<{ url: string }>;
  get(userId: string, id: string): PortResult<Automation>;
  create(userId: string, data: CreateAutomationRequest): PortResult<Automation>;
  update(userId: string, id: string, data: UpdateAutomationRequest): PortResult<Automation>;
  remove(userId: string, id: string): PortResult<Ok>;
  /** `threadId` is absent when the run starts with a check. */
  trigger(userId: string, id: string): PortResult<Ok & { runId: string; threadId?: string }>;
  /** Run a check once, storing nothing and starting no agent. */
  tryCheck(userId: string, data: TryCheckRequest): PortResult<{ jobId: string }>;
  checkTrial(userId: string, trial: CheckTrialRef): PortResult<CheckTrial>;
  runs(userId: string, id: string): PortResult<AutomationRun[]>;
  /** One run of the caller's, whatever its state; its thread only when they own it. */
  run(userId: string, runId: string): PortResult<InboxItem>;
  /**
   * Run a failed run's automation again, or answer the run already in progress
   * (`inProgress`). The failed one becomes reviewed.
   */
  runAgain(
    userId: string,
    runId: string,
  ): PortResult<{ runId: string; threadId?: string; inProgress: boolean }>;
  /** Open the issues a failed run could not open; its end is told as a run's event. */
  retryIssues(userId: string, runId: string): PortResult<Ok>;
  triageRun(userId: string, runId: string, triageStatus: RunTriageStatus): PortResult<Ok>;
}

export interface PipelinesPort {
  list(userId: string, projectId: string): PortResult<Pipeline[]>;
  get(userId: string, id: string): PortResult<Pipeline>;
  create(userId: string, data: CreatePipelineRequest): PortResult<Pipeline>;
  update(userId: string, id: string, data: UpdatePipelineRequest): PortResult<Pipeline>;
  remove(userId: string, id: string): PortResult<Ok>;
  /** Empty for a thread the caller does not own. */
  runsForThread(userId: string, threadId: string): PortResult<PipelineRun[]>;
}

/** Who is calling: the user and the organization the session is acting in. */
export interface ApiCaller {
  userId: string;
  organizationId: string | null;
}

/**
 * The `/api/threads` operations the server answers from its own DB. Writes
 * take the thread `threadProcedure` already loaded and authorized; reads of one
 * thread's messages run after a `view` check.
 */
export interface ThreadsPort {
  list(caller: ApiCaller, query: ThreadQuery<'list'>): PortResult<PaginatedThreadsResponse>;
  /** The first page of each project's list, by the same rules as `list`. */
  projectLists(
    caller: ApiCaller,
    query: ThreadQuery<'projectLists'>,
  ): PortResult<ProjectThreadListsResponse>;
  scratch(userId: string, query: ThreadQuery<'scratch'>): PortResult<PaginatedThreadsResponse>;
  archived(userId: string, query: ThreadQuery<'archived'>): PortResult<ArchivedThreadsResponse>;
  /** Authorizes `view` itself, on the row it reads (hot path: one query). */
  get(userId: string, id: string, query: ThreadQuery<'get'>): PortResult<ThreadWithMessages>;
  messages(
    thread: Pick<Thread, 'id' | 'status'>,
    query: ThreadQuery<'messages'>,
  ): PortResult<PaginatedMessages>;
  searchMessages(
    threadId: string,
    query: ThreadQuery<'searchMessages'>,
  ): PortResult<{ results: MessageSearchResult[] }>;
  /** The whole output of one of the thread's tool calls; 404 for a call of another thread. */
  toolCallOutput(
    threadId: string,
    query: ThreadQuery<'toolCallOutput'>,
  ): PortResult<ToolCallOutputResponse>;
  searchContent(
    userId: string,
    query: ThreadQuery<'searchContent'>,
  ): PortResult<ThreadContentSearchResult>;
  update(userId: string, thread: Thread, data: ThreadPatchRequest): PortResult<Thread>;
  setPermissionMode(userId: string, threadId: string, mode: PermissionMode): PortResult<Thread>;
  setStatus(
    userId: string,
    threadId: string,
    value: ThreadStatus,
    reason?: string,
  ): PortResult<Thread>;
  setStage(userId: string, thread: Thread, value: ThreadStage, reason?: string): PortResult<Thread>;
  /**
   * The owner's client found the thread's work integrated into its base after
   * its worktree went away (missing-worktree-state): move it to `done` once,
   * through `setStage`, unless `shouldSettleIntegrated` says no.
   */
  settleIntegrated(userId: string, thread: Thread): PortResult<{ moved: boolean; thread: Thread }>;
  /** Hold the follow-up queue. Resuming needs the thread's runner: `POST /threads/:id/queue/run`. */
  pauseQueue(threadId: string): PortResult<QueueSummary>;
  /** Put the queue in this order; messages it does not name stay after them. */
  reorderQueue(threadId: string, messageIds: string[]): PortResult<QueueSummary>;
  clearQueue(threadId: string): PortResult<QueueSummary>;
}

export type ThreadAccessLevel = 'view' | 'owner' | 'steer';

/**
 * The server's per-thread access decision (`middleware/thread-access.ts`), the
 * same one its REST routes use. `null` means "404 Thread not found", both for a
 * missing thread and for one the caller may not access (existence-hiding).
 */
export interface ThreadAccessPort {
  authorize(level: ThreadAccessLevel, threadId: string, userId: string): Promise<Thread | null>;
}

export interface ProfilePort {
  get(userId: string): PortResult<ProfileResponse>;
  update(userId: string, data: UpdateProfileRequest): PortResult<UserProfile>;
  /** A short-lived AssemblyAI streaming token; the API key stays on the server. */
  transcribeToken(userId: string): PortResult<{ token: string }>;
  setupCompleted(userId: string): PortResult<{ setupCompleted: boolean }>;
  runnerInviteToken(userId: string): PortResult<{ token: string }>;
  rotateRunnerInviteToken(userId: string): PortResult<{ token: string }>;
}

export interface SettingsPort {
  listAgentProfiles(userId: string): PortResult<{ profiles: AgentExecutionProfileResponse[] }>;
  createAgentProfile(
    userId: string,
    data: CreateAgentExecutionProfileRequest,
  ): PortResult<AgentExecutionProfileResponse>;
  updateAgentProfile(
    userId: string,
    id: string,
    data: UpdateAgentExecutionProfileRequest,
  ): PortResult<AgentExecutionProfileResponse>;
  deleteAgentProfile(userId: string, id: string): PortResult<Ok>;
  /** The caller's binding on a project `projectProcedure('view')` already authorized. */
  getProjectBinding(
    userId: string,
    projectId: string,
  ): PortResult<ProjectAgentProfileBindingResponse>;
  setProjectBinding(
    userId: string,
    projectId: string,
    profileId: string | null,
  ): PortResult<ProjectAgentProfileBindingResponse>;
  /** Whether this server can choose a thread's model by itself (the `auto` model). */
  getModelRouter(): PortResult<{ available: boolean }>;
  /** Instance-level, admin only (`adminProcedure`). */
  getSmtp(): PortResult<SmtpSettingsResponse>;
  saveSmtp(data: SmtpSettingsRequest): PortResult<Ok>;
  testSmtp(): PortResult<Ok & { sentTo: string }>;
}

export interface WatchersPort {
  list(userId: string): PortResult<Watcher[]>;
  /** Stops a live watcher of the caller (404 otherwise); terminal ones stay as they are. */
  cancel(userId: string, id: string): PortResult<Watcher>;
}

export interface ActivitiesPort {
  /** The caller's activities, newest first. */
  list(userId: string): PortResult<Activity[]>;
  /** 404 when it is not the caller's; 409 for a running one whose runner is connected. */
  dismiss(userId: string, id: string): PortResult<RemovedActivities>;
  /** Deletes the caller's finished activities; running ones stay. */
  clearFinished(userId: string): PortResult<RemovedActivities>;
}

export interface JobsPort {
  /** Cancel and log reads stay REST: the runner owns the process and the logfile. */
  /** One page of the caller's jobs, newest first. */
  list(userId: string, page: JobListPage): PortResult<Job[]>;
}

export interface DesignsPort {
  /** The caller's designs in a project `projectProcedure('view')` already authorized. */
  list(userId: string, projectId: string): PortResult<Design[]>;
  create(userId: string, projectId: string, data: CreateDesignBody): PortResult<Design>;
  /** Runs after `authorizeAccess`. */
  get(userId: string, id: string): PortResult<Design>;
  /** Runs after `authorizeAccess`; the folder on disk is the runner's to clean up. */
  remove(userId: string, id: string): PortResult<Ok>;
  /** Only the owner: 404 when missing, 403 when someone else's. */
  authorizeAccess(userId: string, id: string): Promise<ApiFailure | null>;
}

export interface AnalyticsPort {
  overview(userId: string, query: AnalyticsOverviewQuery): PortResult<AnalyticsOverview>;
  timeline(userId: string, query: AnalyticsTimelineQuery): PortResult<AnalyticsTimeline>;
}

export interface PushPort {
  /** The VAPID public key, or `null` when Web Push is not configured. */
  config(): PortResult<{ publicKey: string | null }>;
  /** 503 when Web Push is not configured. */
  subscribe(userId: string, subscription: PushSubscriptionBody): PortResult<Ok>;
  unsubscribe(userId: string, endpoint: string): PortResult<Ok>;
  /** Sends a test notification to one of the caller's subscriptions (503 when it fails). */
  test(userId: string, endpoint: string): PortResult<Ok>;
}

/** A startup command row: the shared type plus the preview port it may declare. */
export type ProjectCommand = StartupCommand & { port?: number; portEnvVar?: string };

/**
 * The project operations the server answers itself. Creation and the
 * filesystem / git operations are the runner's and stay REST. Every method that
 * takes a `projectId` runs after `projectProcedure` checked the caller's access.
 */
export interface ProjectsPort {
  /**
   * The caller's effective role on a project, as the server authorizes it, so
   * a client can hide what it would refuse. Never the basis of a decision.
   */
  myRole(userId: string, projectId: string): PortResult<{ role: Role }>;
  /** Own + shared projects, or one organization's (403 for a non-member). */
  list(caller: ApiCaller, query: ListProjectsQuery): PortResult<Project[]>;
  /** The caller's project whose URL patterns match `url`. */
  resolve(userId: string, url: string): PortResult<ResolveProjectResponse>;
  /** Owner-only fields (path, system prompt, permission mode) answer 403 for anyone else. */
  update(userId: string, projectId: string, data: UpdateProjectBody): PortResult<Project>;
  remove(projectId: string): PortResult<Ok>;
  reorder(userId: string, projectIds: string[]): PortResult<Ok>;
  members(projectId: string): PortResult<{ members: ProjectMemberEntry[] }>;
  addMember(
    projectId: string,
    userId: string,
    role: string | undefined,
  ): PortResult<Omit<ProjectMemberEntry, 'user'>>;
  /** Admins remove anyone; a member may remove themselves (403 otherwise). */
  removeMember(actorId: string, projectId: string, userId: string): PortResult<Ok>;
  /** The caller's own working directory for a shared project (absolute, 400 otherwise). */
  setLocalPath(userId: string, projectId: string, localPath: string): PortResult<Ok>;
  commands(projectId: string): PortResult<ProjectCommand[]>;
  createCommand(projectId: string, data: ProjectCommandBody): PortResult<ProjectCommand>;
  updateCommand(projectId: string, commandId: string, data: ProjectCommandBody): PortResult<Ok>;
  deleteCommand(projectId: string, commandId: string): PortResult<Ok>;
}

/**
 * The caller's own connection to GitHub through the deployment's App
 * (github-app-one-click-connect). Built per request: GitHub returns the user to
 * the request's origin. Never answers a credential. 502 when GitHub cannot be
 * asked.
 */
export interface GithubConnectionPort {
  /** The one thing this user can do next, for a project's repository or the account alone. */
  status(
    user: { id: string; isAdmin: boolean },
    projectId: string | null,
  ): PortResult<GithubConnectionStatus>;
  /** The page on GitHub that does it. 409 while users cannot connect through the App. */
  start(userId: string, data: StartGithubConnectionBody): PortResult<GithubConnectionStart>;
  /** The browser came back. 400 for a return this user did not start, used or expired. */
  complete(
    userId: string,
    data: CompleteGithubConnectionBody,
  ): PortResult<GithubConnectionComplete>;
  /** Forget the caller's connection; other users' stay. */
  disconnect(userId: string): PortResult<Ok>;
}

/**
 * The deployment's GitHub App (sandbox-github-app-tokens), admin only. Built
 * per request: the manifest flow returns the admin to the request's origin.
 */
export interface GithubAppPort {
  /** Whether an App is connected, and from where; never the key. */
  status(): PortResult<GithubAppStatus>;
  /** The admin's accounts, and the one that owns the project's repository. */
  accounts(userId: string, projectId: string | null): PortResult<GithubAppAccounts>;
  /** 409 when the App comes from server variables, 400 without a usable Origin. */
  startManifest(
    userId: string,
    data: StartGithubAppManifestBody,
  ): PortResult<GithubAppManifestStart>;
  /**
   * Connect an App that already exists, checked with GitHub as that App
   * (`GET /app`). 409 when the App comes from server variables, 400 when the
   * key is not a PEM key or GitHub refuses the ID and key, 502 when GitHub
   * cannot be asked.
   */
  connectExisting(userId: string, data: ConnectExistingGithubAppBody): PortResult<GithubAppStatus>;
  disconnect(): PortResult<Ok>;
}

/**
 * The caller's personal API tokens (public-rest-api-v1). Every method acts on
 * the caller's own tokens only; the plaintext is returned once, by `create`.
 */
export interface PersonalTokensPort {
  /** Newest first, revoked and expired included; never the plaintext. */
  list(userId: string): PortResult<PersonalAccessTokenInfo[]>;
  create(userId: string, data: CreatePersonalTokenBody): PortResult<CreatedPersonalToken>;
  /** 404 when the token is not the caller's or is already revoked. */
  revoke(userId: string, id: string): PortResult<Ok>;
}

/** The caller's thread sandboxes that exist at a provider (thread-sandboxes). */
export interface SandboxesPort {
  /** Newest first; failed and lost sandboxes are left out. */
  list(userId: string): PortResult<ThreadSandboxSummary[]>;
}

/**
 * The caller's interface state that follows them between browsers (grid,
 * sidebar, appearance, panel sizes). Every method acts on the caller's own rows.
 */
export interface UiStatePort {
  get(userId: string): PortResult<UiStateResponse>;
  /** 400 when the patch would leave more keys stored than the limit. */
  patch(userId: string, data: UiStatePatchBody): PortResult<Ok>;
}

/**
 * The caller's artifacts (form-artifacts). Every method acts on artifacts the
 * caller made: anyone else's is 404. A link's path is answered once, when the
 * link is made.
 */
export interface ArtifactsPort {
  /** Newest first, optionally those of one project. */
  list(userId: string, projectId?: string): PortResult<ArtifactInfo[]>;
  get(userId: string, id: string): PortResult<ArtifactDetail>;
  /** 400 when the Markdown is not a questionnaire; 404 for a project the caller cannot view. */
  createForm(userId: string, data: CreateFormArtifactBody): PortResult<CreatedArtifact>;
  remove(userId: string, id: string): PortResult<Ok>;
  /** 409 when the artifact has as many links as it may. */
  createLink(userId: string, id: string, label?: string): PortResult<CreatedArtifactLink>;
  /** 404 when the link is not the artifact's or is already revoked. */
  revokeLink(userId: string, id: string, linkId: string): PortResult<Ok>;
  answersMarkdown(userId: string, id: string, linkId: string): PortResult<ArtifactAnswersMarkdown>;
}

/** The caller of a runner operation: an instance admin reaches every runner. */
export interface RunnerCaller {
  userId: string;
  role: string | null;
}

/**
 * The runner operations a user calls and the server answers itself. What a
 * runner calls with its own credential (register, enrollment start / poll,
 * heartbeat, tasks) stays REST. Someone else's runner answers 404, never 403,
 * so its existence is not disclosed.
 */
export interface RunnersPort {
  /** Every runner for an admin, the caller's own for anyone else. */
  list(caller: RunnerCaller): PortResult<{ runners: RunnerInfo[] }>;
  remove(caller: RunnerCaller, runnerId: string): PortResult<Ok>;
  assignProject(
    caller: RunnerCaller,
    runnerId: string,
    data: AssignRunnerProjectBody,
  ): PortResult<RunnerProjectAssignment>;
  unassignProject(caller: RunnerCaller, runnerId: string, projectId: string): PortResult<Ok>;
  /**
   * A pending enrollment, for the confirm dialog (404 when unknown or expired,
   * 429 after too many wrong codes from the caller).
   */
  enrollment(userId: string, userCode: string): PortResult<EnrollmentInfo>;
  /** Binds a pending enrollment to the caller; `code` carries the refusal reason. */
  approveEnrollment(userId: string, userCode: string): PortResult<{ ok: true; runnerId: string }>;
}

/**
 * Which of the owner's runners serves one project (project-runner-binding).
 * Only the project OWNER may read or change it (404 for anyone else); a runner
 * that loses access has the project's running agents stopped.
 */
export interface ProjectRunnersPort {
  settings(userId: string, projectId: string): PortResult<ProjectRunnerSettingsResponse>;
  update(
    userId: string,
    projectId: string,
    data: UpdateProjectRunnerSettingsBody,
  ): PortResult<ProjectRunnerSettingsResponse>;
  /** Choose the user's default runner; their projects without a runner get it. */
  setGeneralRunner(userId: string, runnerId: string): PortResult<{ generalRunnerId: string }>;
}

/**
 * The caller's own issue factory for one project (change issue-factory). The
 * procedure has already checked the project capability (`view` to read, `steer`
 * to save); every method acts on the caller's own row only.
 */
export interface FactoryPort {
  /** `null` when the caller never configured one. */
  settings(userId: string, projectId: string): PortResult<FactorySettings | null>;
  /** Saves and reschedules the server's watcher; audited. */
  save(
    userId: string,
    projectId: string,
    data: Omit<SaveFactorySettingsInput, 'projectId'>,
  ): PortResult<FactorySettings>;
  /** Drops a member's explicit override for one definable setting so `.funny/factory.yaml` or default applies. */
  dropOverride(
    userId: string,
    projectId: string,
    field: FactoryDefinableField,
  ): PortResult<FactorySettings>;
  /** Newest first; empty when there is no factory. */
  runs(userId: string, projectId: string): PortResult<FactoryRun[]>;
  /** Outcome breakdown grouped by step, agent and flow version over a rolling window or one period. */
  outcomes(
    userId: string,
    projectId: string,
    selection: FactoryOutcomesSelection,
  ): PortResult<FactoryOutcomesResponse>;
  /** The factory's figures for each of the last `count` weeks or months, oldest first. */
  outcomeSeries(
    userId: string,
    projectId: string,
    period: FactoryOutcomePeriod,
    count: number,
  ): PortResult<FactoryOutcomeSeriesResponse>;
  /** Declared gates (`approval` steps) opened on one run of the caller's factory. */
  gates(userId: string, projectId: string, runId: string): PortResult<FactoryGateAnswer[]>;
  /** Answer an open declared gate (`approval` step) from the member's browser session. */
  answerGate(userId: string, input: AnswerFactoryGateInput): PortResult<FactoryGateAnswer>;
  /** What the agent implementing one run of the caller's factory noticed outside its ticket. */
  findings(userId: string, projectId: string, runId: string): PortResult<FactoryRunFinding[]>;
  /** Dismiss an open finding of the caller's factory, with a reason. */
  dismissFinding(userId: string, input: DismissFindingInput): PortResult<FactoryRunFinding>;
  /** List benchmark suite runs for the caller's factory. */
  listBenchmarkRuns(userId: string, projectId: string): PortResult<FactoryBenchmarkRunResults[]>;
  /** Start a benchmark suite run (`manage` access; enforces per-suite trial limit). */
  startBenchmark(
    userId: string,
    input: StartBenchmarkSuiteInput,
  ): PortResult<FactoryBenchmarkRunResults>;
  /** Cancel a running benchmark suite (`manage` access). */
  cancelBenchmark(
    userId: string,
    input: CancelBenchmarkRunInput,
  ): PortResult<{ cancelledTrials: number; branchesToDelete: string[] }>;
  /** Read aggregated results for one benchmark run. */
  benchmarkResults(
    userId: string,
    input: BenchmarkResultsInput,
  ): PortResult<FactoryBenchmarkRunResults>;
  /**
   * The runs of all the caller's factories, across projects, that have threads
   * and have not ended (in flight, or waiting for the caller).
   */
  activeRuns(userId: string): PortResult<FactoryRun[]>;
  /**
   * The factory view: the runs of all the caller's factories, across projects,
   * that have not ended (queued too) or failed recently, newest first.
   */
  queueRuns(userId: string): PortResult<FactoryQueueRun[]>;
  /** Full details for one run of the caller's factory (including review criteria, findings and proof output). */
  run(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * The lanes of all the caller's factories, across projects, active and
   * finished: the factory view's lane filter (openspec factory-lanes D10).
   */
  queueLanes(userId: string): PortResult<FactoryQueueLane[]>;
  /** Stop one run of the caller's factory and its agent threads; audited. */
  stopRun(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * Put a failed (or waiting) run of the caller's factory back in flight;
   * audited. Answers `unsaved-work` (nothing changed) when the run's earlier
   * worktrees hold work, unless `discardUnsaved`.
   */
  retryRun(
    userId: string,
    projectId: string,
    runId: string,
    options: { discardUnsaved: boolean },
  ): PortResult<FactoryRetryResult>;
  /** Open a parked too-large run's proposed parts as issues; the run ends `done`. */
  splitRun(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * Approve merging a run's held high-risk commit, then retry the run. Refused
   * (409) unless `expectedSha`, the commit the member was shown, is the held one.
   */
  approveMerge(
    userId: string,
    projectId: string,
    runId: string,
    expectedSha: string,
  ): PortResult<FactoryRun>;
  /**
   * Mark a run of the caller's factory that ended with no change as done: the
   * member agrees nothing needs changing. Refused (409) for any other run. Audited.
   */
  markRunDone(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * Put a run of the caller's factory on hold with `reason`: one waiting for a
   * person or that ended without merging. Refused (409) for any other run.
   * Its issue gets the on-hold label. Audited.
   */
  holdRun(userId: string, projectId: string, runId: string, reason: string): PortResult<FactoryRun>;
  /**
   * Release a run on hold: back to the queue, triaged again. Refused (409)
   * for a run not on hold. Audited.
   */
  releaseRun(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * Approve the spec draft of `revision` of a run waiting on its spec (openspec
   * factory-spec-stage): the run goes back to the queue with the draft's
   * contract. Refused (409) when the run left `needs_spec` or a newer draft
   * was stored. Only from a member's browser session. Audited.
   */
  approveSpec(
    userId: string,
    projectId: string,
    runId: string,
    revision: number,
  ): PortResult<FactoryRun>;
  /**
   * Reopen a run's spec: the approval is dropped and the spec writer asked to
   * revise it. Refused (409) for a run in flight. Audited.
   */
  reopenSpec(userId: string, projectId: string, runId: string): PortResult<FactoryRun>;
  /**
   * Close the pull request of a run of the caller's factory that a newer run
   * of its issue replaced, and delete its branch. Refused (409) for a run that
   * was not replaced, has not ended or has no pull request of its own; 502
   * when GitHub refuses. A merged pull request is left as it is. Audited.
   */
  closeReplacedPr(
    userId: string,
    projectId: string,
    runId: string,
  ): PortResult<FactoryReplacedPrClose>;
  /**
   * Say a run of the caller's factory that triage classed as a lint cleanup is
   * not one (`false`), or take that back (`true`), which changes how its risk
   * is classed; a run held for its risk is retried. Audited.
   */
  setLintCleanup(
    userId: string,
    projectId: string,
    runId: string,
    lintCleanup: boolean,
  ): PortResult<FactoryRun>;
  /**
   * Say what kind of change a run of the caller's factory is, in place of
   * triage: it decides what its regression proof runs. A run that waits on its
   * proof goes back in flight. Audited.
   */
  setChangeKind(
    userId: string,
    projectId: string,
    runId: string,
    kind: FactoryChangeKind,
  ): PortResult<FactoryRun>;
  /**
   * The requests agents made that the caller approve a held merge, newest
   * first, each brought in line with its run. Empty without a factory.
   */
  approvalRequests(userId: string, projectId: string): PortResult<FactoryApprovalRequest[]>;
  /** Decline one pending request (404 not the caller's, 409 no longer pending); the run stays held. */
  declineApprovalRequest(
    userId: string,
    projectId: string,
    requestId: string,
  ): PortResult<FactoryApprovalRequest>;
  /**
   * Queue chosen issues of the project's repository in the caller's own factory
   * with one flow (change factory-manual-queue). Refused as a whole (409) when
   * the factory is paused or cannot work now, 400 for an unusable flow; per
   * issue otherwise. Audited.
   */
  submitIssues(
    userId: string,
    projectId: string,
    input: { issueNumbers: number[]; flowName: string; route?: FactoryRunRoute },
  ): PortResult<FactorySubmitResult>;
  /** The flows a send may pick: the built-ins, plus the repository's when it can be read. */
  flows(userId: string, projectId: string): PortResult<FactoryFlowOption[]>;
  /** The YAML of one flow, as the caller's factory would load it (repository copy or built-in). */
  flowDefinition(
    userId: string,
    projectId: string,
    flowName: string,
  ): PortResult<FactoryFlowDefinition>;
  /** How the project's repository merges through the merge queue, and why. */
  readiness(userId: string, projectId: string): PortResult<FactoryReadiness>;
  /**
   * Open an issue asking for CI on the merge queue's branches and send it to
   * the caller's factory, as a normal run (D12: the fix is a pull request the
   * factory opens, never an edit of branch rules). 409 when CI already runs
   * there or the factory cannot work now. Audited.
   */
  proposeQueueCi(userId: string, projectId: string): PortResult<FactoryQueueCiProposal>;
  /**
   * One flow loaded as an admitted run of the caller's factory would load it
   * now, with its summary or every problem. Reads only: no run, no thread.
   */
  validateFlow(
    userId: string,
    projectId: string,
    flowName: string,
  ): PortResult<FactoryFlowValidation>;
  /** The open blockers of some issues, and whether the caller's factory has each. */
  blockers(
    userId: string,
    projectId: string,
    issueNumbers: number[],
  ): PortResult<FactoryIssueBlockers[]>;
  /** Remove the issues waiting in the caller's factory queue; audited. */
  clearQueue(userId: string, projectId: string): PortResult<FactoryQueueClearResult>;
  /** Clear the queue and stop every run in progress of the caller's factory; audited. */
  stopAll(userId: string, projectId: string): PortResult<FactoryQueueClearResult>;
  /**
   * Close the incident that pauses the caller's factory (a broken base
   * branch), so admissions resume; 404 when there is none. Audited. Answers
   * the settings as they are afterwards.
   */
  closeIncident(userId: string, projectId: string): PortResult<FactorySettings>;
  /**
   * Lift the account usage limit pause of the caller's factories (openspec
   * factory-account-limit-pause, D7): the runs it holds continue and
   * admissions resume; 404 when there is none. Audited. Answers the settings
   * as they are afterwards.
   */
  resumeAccountLimit(userId: string, projectId: string): PortResult<FactorySettings>;
  /** The schedule triggers of the caller's factory (change flow-triggers); empty without one. */
  triggers(userId: string, projectId: string): PortResult<FactoryTrigger[]>;
  /**
   * Create or change a schedule trigger of the caller's factory. 400 for a
   * schedule that cannot run, a reserved input name, or a flow that cannot run
   * without an issue; audited.
   */
  saveTrigger(
    userId: string,
    projectId: string,
    data: {
      id?: string;
      name: string;
      schedule: string;
      flowName: string;
      inputs: Record<string, string>;
      enabled: boolean;
    },
  ): PortResult<FactoryTrigger>;
  /** Remove a schedule trigger of the caller's factory; audited. */
  removeTrigger(userId: string, projectId: string, triggerId: string): PortResult<{ ok: true }>;
  /** Whether a flow can run without an issue, and the inputs to type to start it. Reads only. */
  issuelessFlow(
    userId: string,
    projectId: string,
    flowName: string,
  ): PortResult<FactoryIssuelessFlow>;
  /**
   * Start one run of a flow of the caller's factory now, without an issue.
   * Refused (409) when the factory is paused or cannot work now, 400 for a
   * flow that needs an issue or an input left out. Audited.
   */
  runFlow(
    userId: string,
    projectId: string,
    input: { flowName: string; inputs: Record<string, string> },
  ): PortResult<FactoryRun>;
  /** Parallel feature lanes of the caller's factory (openspec factory-lanes); empty without one. */
  lanes(userId: string, projectId: string): PortResult<FactoryLane[]>;
  /** Remove a lane of the caller's factory (refused while a run or sync is in flight). Audited. */
  removeLane(userId: string, projectId: string, name: string): PortResult<{ ok: true }>;
  /** Ask for a lane's sync now (or retry one waiting for a person). Audited. */
  syncLane(userId: string, projectId: string, name: string): PortResult<FactoryLaneSyncResult>;
  /** Open the final pull request that merges a lane into the factory's base branch. Audited. */
  finishLane(userId: string, projectId: string, name: string): PortResult<FactoryLaneFinishResult>;
  /**
   * Change a lane's own base or finish branch (refused while its sync is in
   * flight or its finish pull request is open). A new base resyncs the lane. Audited.
   */
  setLaneBranches(
    userId: string,
    input: SetFactoryLaneBranchesInput,
  ): PortResult<FactoryLaneBranchesResult>;
  /** Start (or return an existing open) guided regression-proof flow setup. */
  startFlowSetup(
    userId: string,
    projectId: string,
    flowName?: string,
  ): PortResult<FactoryFlowSetupView>;
  /** Current or most recent flow setup for the caller, project and flow. */
  flowSetup(
    userId: string,
    projectId: string,
    flowName?: string,
  ): PortResult<FactoryFlowSetupView | null>;
  /** Confirm and push a proposed flow file or explicit opt-out to the default branch. */
  confirmFlowSetup(
    userId: string,
    projectId: string,
    setupId: string,
    fileSha: string,
    variant: 'rules' | 'opt-out',
  ): PortResult<FactoryFlowSetupView>;
  /** Push the setup branch and open a pull request after a branch-rule push rejection. */
  openFlowSetupPullRequest(
    userId: string,
    projectId: string,
    setupId: string,
  ): PortResult<FactoryFlowSetupView>;
  /** Discard a proposed, push-rejected, or PR-open flow setup and clean up its workspace. */
  discardFlowSetup(
    userId: string,
    projectId: string,
    setupId: string,
  ): PortResult<FactoryFlowSetupView>;
}

/** The server's authorization decisions that are not about one thread. */
export interface AuthzPort {
  /**
   * The project decision of the REST `requireProjectAccess`: `null` when the
   * caller holds `capability`, else 404 (no role: the project looks absent) or 403.
   */
  projectAccess(
    capability: Capability,
    projectId: string,
    userId: string,
    /** The 403 message; `Access denied` by default. */
    forbidden?: string,
  ): Promise<ApiFailure | null>;
  /** Records a refused admin-only call, as the REST `requireAdmin` audits it. */
  adminRefused(userId: string, path: string, role: string | null): void;
}

/**
 * A project's secrets (openspec project-secrets). No method returns a value.
 * The procedure checked `view` to list and `steer` to write; the port demands
 * `manage` for a shared secret (403) and keeps personal ones to the caller.
 */
export interface ProjectSecretsPort {
  /** The project's shared secrets plus the caller's own, by name. */
  list(userId: string, projectId: string): PortResult<ProjectSecretSummary[]>;
  /** Creates the secret or changes the one with this name and scope; audited. */
  set(userId: string, input: SetProjectSecretInput): PortResult<ProjectSecretSummary>;
  /** 404 when the secret is not visible to the caller; audited. */
  remove(userId: string, projectId: string, id: string): PortResult<Ok>;
}

/**
 * The caller's own sign-ins to a project's MCP servers (openspec
 * mcp-sign-in-for-every-agent). No method returns a token.
 */
export interface McpConnectionsPort {
  list(userId: string, projectId: string): PortResult<McpConnectionSummary[]>;
  /** 404 when it is not one of the caller's in this project; audited. */
  signOut(userId: string, projectId: string, id: string): PortResult<Ok>;
}

/**
 * The owner's controls over messages other threads sent to one of their threads
 * (openspec thread-to-thread-messages). The procedures authorized `owner` on the
 * receiving thread; the port also checks the message belongs to it (404).
 */
export interface ThreadMessagesPort {
  /** The caller's threads that have a held message (the thread list marks them). */
  listHeldThreads(userId: string): PortResult<string[]>;
  listHeld(userId: string, threadId: string): PortResult<ThreadMessage[]>;
  /** 409 when the message was already sent or discarded. */
  send(userId: string, threadId: string, messageId: string): PortResult<ThreadMessage>;
  discard(userId: string, threadId: string, messageId: string): PortResult<ThreadMessage>;
  setDirect(userId: string, threadId: string, direct: boolean): PortResult<{ direct: boolean }>;
}

/**
 * Secret requests on one thread (openspec agent-secret-requests). The procedure
 * authorized the thread (`view` to read, `owner` to answer); the port checks
 * the request belongs to it. No answer carries a value.
 */
export interface SecretRequestsPort {
  get(userId: string, threadId: string, requestId: string): PortResult<SecretRequestView>;
  /** 409 when the request was answered, declined, expired or cancelled. */
  answer(
    userId: string,
    input: {
      threadId: string;
      requestId: string;
      value: string;
      shared?: boolean;
      allowInSandbox?: boolean;
    },
  ): PortResult<SecretRequestView>;
  /** Delete the secret a deletion request names. 409 when it takes no answer any more. */
  approveDeletion(
    userId: string,
    threadId: string,
    requestId: string,
  ): PortResult<SecretRequestView>;
  decline(userId: string, threadId: string, requestId: string): PortResult<SecretRequestView>;
}

/**
 * Threads an agent asked to start on another of its owner's runners (openspec
 * spawn-thread-on-another-runner). The procedure authorized the asking thread
 * (`view` to read, `owner` to answer); the port checks the request is its own.
 */
export interface SpawnRequestsPort {
  get(userId: string, threadId: string, requestId: string): PortResult<SpawnRequestView>;
  /** Start the thread. 409 when the request takes no answer any more. */
  approve(userId: string, threadId: string, requestId: string): PortResult<SpawnRequestView>;
  decline(userId: string, threadId: string, requestId: string): PortResult<SpawnRequestView>;
}

/**
 * Stored workflow runs (openspec durable-workflow-runs). A run is its thread
 * owner's only: the methods on one run follow `authorizeAccess`, and `start`
 * follows the thread's `owner` check.
 */
export interface WorkflowRunsPort {
  /** 404 for another user's run, as for a missing one. */
  authorizeAccess(userId: string, id: string): Promise<ApiFailure | null>;
  list(userId: string, projectId: string): PortResult<WorkflowRunSummary[]>;
  approvals(userId: string): PortResult<WorkflowApproval[]>;
  get(id: string): PortResult<WorkflowRunDetail>;
  start(
    threadId: string,
    request: Omit<StartWorkflowRunInput, 'id'>,
  ): PortResult<StartWorkflowRunResult>;
  /** 409 when the run ended. */
  cancel(id: string): PortResult<{ ok: true }>;
  /** 409 when the run did not fail, or the thread has a working one. */
  resume(id: string): PortResult<{ ok: true }>;
  /** 409, saying how, when the approval was answered or closed. */
  answer(id: string, answer: Omit<AnswerWorkflowApprovalInput, 'id'>): PortResult<{ ok: true }>;
}

/** Storage cleanup (openspec storage-cleanup): the caller's policy, runs, a project's override. */
export interface StorageCleanupPort {
  get(userId: string): PortResult<StorageCleanupState>;
  /** Saves the policy; a change runs the cleanup at once when it is on. */
  save(userId: string, policy: WorktreeCleanupPolicy): PortResult<StorageCleanupState>;
  /** "Delete now": runs the rules whatever the automatic switch; 502 without a server runner transport. */
  runNow(userId: string): PortResult<CleanupReport>;
  getProject(projectId: string): PortResult<ProjectWorktreeCleanup>;
  saveProject(
    userId: string,
    projectId: string,
    cleanup: ProjectWorktreeCleanup,
  ): PortResult<ProjectWorktreeCleanup>;
}

export interface CodeToursPort {
  list(userId: string, projectId?: string): PortResult<CodeTourListItem[]>;
  getForThread(userId: string, threadId: string): PortResult<CodeTourRecord | null>;
  save(userId: string, threadId: string, document: CodeTourDocument): PortResult<CodeTourRecord>;
  updateProgress(
    userId: string,
    threadId: string,
    progress: CodeTourProgress,
  ): PortResult<CodeTourRecord>;
  remove(userId: string, threadId: string): PortResult<{ ok: true }>;
  generate(userId: string, input: GenerateCodeTourInput): PortResult<GeneratedCodeTourRun>;
}

export interface PulsePort {
  state(
    userId: string,
    query?: import('@funny/shared/contracts/pulse').PulseIndexQuery,
  ): PortResult<import('@funny/shared/contracts/pulse').PulseStateResponse>;
  ensureThread(userId: string): PortResult<{ threadId: string }>;
  markSeen(
    userId: string,
    input: import('@funny/shared/contracts/pulse').PulseMarkSeenInput,
  ): PortResult<{ marked: number }>;
  setPaused(userId: string, paused: boolean): PortResult<{ paused: boolean }>;
}

export interface ApiPorts {
  automations: AutomationsPort;
  pipelines: PipelinesPort;
  threads: ThreadsPort;
  threadMessages: ThreadMessagesPort;
  profile: ProfilePort;
  settings: SettingsPort;
  watchers: WatchersPort;
  jobs: JobsPort;
  activities: ActivitiesPort;
  designs: DesignsPort;
  analytics: AnalyticsPort;
  push: PushPort;
  projects: ProjectsPort;
  runners: RunnersPort;
  githubApp: GithubAppPort;
  githubConnection: GithubConnectionPort;
  personalTokens: PersonalTokensPort;
  sandboxes: SandboxesPort;
  uiState: UiStatePort;
  artifacts: ArtifactsPort;
  codeTours: CodeToursPort;
  projectRunners: ProjectRunnersPort;
  factory: FactoryPort;
  projectSecrets: ProjectSecretsPort;
  secretRequests: SecretRequestsPort;
  spawnRequests: SpawnRequestsPort;
  mcpConnections: McpConnectionsPort;
  storageCleanup: StorageCleanupPort;
  workflowRuns: WorkflowRunsPort;
  pulse: PulsePort;
  threadAccess: ThreadAccessPort;
  authz: AuthzPort;
}
