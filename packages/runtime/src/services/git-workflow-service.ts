/**
 * @domain subdomain: Git Operations
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 * @domain emits: git:workflow_progress (via WSBroker)
 * @domain depends: GitPipelines, PipelineEngine, WSBroker
 *
 * Thin executor that selects the right pipeline for a git workflow action
 * and runs it. All node logic lives in git-pipelines.ts.
 */

import { runPipeline, type PipelineRunOptions } from '@funny/pipelines';
import type {
  GitWorkflowAction,
  GitWorkflowProgressStep,
  WSGitWorkflowProgressData,
} from '@funny/shared';

import { log } from '../lib/logger.js';
import { beginActivity, type ActivityHandle } from './activity-tracker.js';
import { type CommitHooks, planCommitHooks } from './commit-hooks.js';
import { getActionPipeline, deriveSteps, type GitPipelineContext } from './git-pipelines.js';
import { getPipelineForProject } from './pipeline-manager.js';
import { emitWorkflowEvent } from './workflow-event-helpers.js';
import { wsBroker } from './ws-broker.js';

// ── Types ────────────────────────────────────────────────────

export interface WorkflowParams {
  /** threadId for thread-scoped, projectId for project-scoped */
  contextId: string;
  threadId?: string;
  projectId?: string;
  userId: string;
  cwd: string;
  /** The project's own checkout, whose hook settings apply. */
  projectRoot: string;
  action: GitWorkflowAction;
  message?: string;
  filesToStage?: string[];
  filesToUnstage?: string[];
  amend?: boolean;
  noVerify?: boolean;
  prTitle?: string;
  prBody?: string;
  targetBranch?: string;
  cleanup?: boolean;
}

// ── Lock ─────────────────────────────────────────────────────

const activeWorkflows = new Map<string, AbortController>();

export function isWorkflowActive(contextId: string): boolean {
  return activeWorkflows.has(contextId);
}

// ── Progress helpers ─────────────────────────────────────────

function emitProgress(
  userId: string,
  contextId: string,
  workflowId: string,
  status: WSGitWorkflowProgressData['status'],
  action: GitWorkflowAction,
  steps: GitWorkflowProgressStep[],
) {
  const title = TITLES[action];
  wsBroker.emitToUser(userId, {
    type: 'git:workflow_progress',
    threadId: contextId,
    data: { workflowId, status, title, action, steps },
  });
}

function markStep(
  steps: GitWorkflowProgressStep[],
  stepId: string,
  update: Partial<GitWorkflowProgressStep>,
): GitWorkflowProgressStep[] {
  return steps.map((s) => (s.id === stepId ? { ...s, ...update } : s));
}

// ── Constants ────────────────────────────────────────────────

const TITLES: Record<GitWorkflowAction, string> = {
  commit: 'Committing changes',
  amend: 'Amending commit',
  'commit-push': 'Commit & push',
  'commit-pr': 'Commit & create PR',
  'commit-merge': 'Commit & merge',
  push: 'Pushing',
  merge: 'Merging',
  'create-pr': 'Creating pull request',
};

const NO_HOOKS: CommitHooks = { commands: [], replacesGitHook: false, needsReview: false };

const HOOKS_NEED_REVIEW =
  'Pre-commit hooks not run: review and allow them in Project settings > Hooks';

/** The message of a failed workflow: the pipeline's error, else the failed step's. */
function workflowFailure(error: string | undefined, steps: GitWorkflowProgressStep[]): string {
  if (error) return error;
  const failed = steps.find((s) => s.status === 'failed');
  return failed?.error || (failed ? `${failed.label} failed` : 'Workflow failed');
}

function isCommitAction(action: GitWorkflowAction): boolean {
  return ['commit', 'amend', 'commit-push', 'commit-pr', 'commit-merge'].includes(action);
}

function hooksOf(params: WorkflowParams): Promise<CommitHooks> {
  if (!isCommitAction(params.action) || params.noVerify) return Promise.resolve(NO_HOOKS);
  return planCommitHooks(params.projectRoot, params.cwd);
}

/** Said where the user looks for them: the commit goes on without the project's hooks. */
function sayHooksNeedReview(
  needsReview: boolean,
  steps: GitWorkflowProgressStep[],
): GitWorkflowProgressStep[] {
  return needsReview ? markStep(steps, 'hooks', { label: HOOKS_NEED_REVIEW }) : steps;
}

// ── Main executor ────────────────────────────────────────────

/** The id of a workflow that started; its progress arrives as events. */
interface StartedWorkflow {
  workflowId: string;
}

export function executeWorkflow(params: WorkflowParams): StartedWorkflow {
  if (activeWorkflows.has(params.contextId)) {
    throw new Error('A workflow is already in progress');
  }

  const workflowId = crypto.randomUUID();
  const abortController = new AbortController();
  activeWorkflows.set(params.contextId, abortController);
  // Thread workflows (the review pane) are tracked as activities
  // (track-background-activities); project-scoped ones are not.
  const activity: ActivityHandle | null = params.threadId
    ? beginActivity({
        id: workflowId,
        kind: 'git.workflow',
        userId: params.userId,
        projectId: params.projectId,
        threadId: params.threadId,
        title: TITLES[params.action],
        input: { action: params.action },
      })
    : null;

  // Launch the workflow asynchronously so we can await the pipeline config
  void (async () => {
    // Discover hooks for commit actions
    const { commands: hooks, replacesGitHook, needsReview } = await hooksOf(params);

    // Check if pipeline is enabled for this project
    const pipelineConfig = params.projectId ? await getPipelineForProject(params.projectId) : null;
    const pipelineEnabled = !!pipelineConfig?.enabled;

    // Create bound helpers for progress emission (close over `steps`)
    let steps: GitWorkflowProgressStep[] = [];

    const emit = (status: WSGitWorkflowProgressData['status']) =>
      emitProgress(params.userId, params.contextId, workflowId, status, params.action, steps);

    const setStep = (stepId: string, update: Partial<GitWorkflowProgressStep>) => {
      steps = markStep(steps, stepId, update);
      emit('step_update');
      if (update.status === 'running') {
        const label = steps.find((s) => s.id === stepId)?.label;
        if (label) activity?.step(label);
      }
    };

    // Build the unified context
    const initialCtx: GitPipelineContext = {
      contextId: params.contextId,
      threadId: params.threadId,
      projectId: params.projectId,
      userId: params.userId,
      cwd: params.cwd,
      action: params.action,
      message: params.message,
      filesToStage: params.filesToStage,
      filesToUnstage: params.filesToUnstage,
      amend: params.amend,
      noVerify: params.noVerify,
      prTitle: params.prTitle,
      prBody: params.prBody,
      targetBranch: params.targetBranch,
      cleanup: params.cleanup,
      hooks,
      hooksReplaceGitHook: replacesGitHook,
      workflowId,
      steps,
      emit,
      setStep,
      // Pipeline config
      pipelineEnabled,
      precommitFixEnabled: pipelineConfig?.precommitFixEnabled ?? false,
      precommitFixModel: pipelineConfig?.precommitFixModel ?? 'sonnet',
      precommitFixMaxIterations: pipelineConfig?.precommitFixMaxIterations ?? 3,
      reviewModel: pipelineConfig?.reviewModel ?? 'sonnet',
      fixModel: pipelineConfig?.fixModel ?? 'sonnet',
      maxReviewIterations: pipelineConfig?.maxIterations ?? 10,
      // Custom prompt overrides
      reviewerPrompt: pipelineConfig?.reviewerPrompt,
      correctorPrompt: pipelineConfig?.correctorPrompt,
      precommitFixerPrompt: pipelineConfig?.precommitFixerPrompt,
      commitMessagePrompt: pipelineConfig?.commitMessagePrompt,
      testFixerPrompt: pipelineConfig?.testFixerPrompt,
      // Test auto-fix config
      testEnabled: pipelineConfig?.testEnabled ?? false,
      testCommand: pipelineConfig?.testCommand ?? null,
      testFixEnabled: pipelineConfig?.testFixEnabled ?? false,
      testFixModel: pipelineConfig?.testFixModel ?? 'sonnet',
      testFixMaxIterations: pipelineConfig?.testFixMaxIterations ?? 3,
      // Test auto-fix tracking (initialized empty)
      testOutput: null,
      testPassed: false,
      testIteration: 1,
      testFixerThreadId: null,
      // Review-fix tracking (initialized empty)
      commitSha: null,
      iteration: 1,
      reviewerThreadId: null,
      verdict: null,
      findings: null,
      correctorThreadId: null,
      patchDiff: null,
      noChanges: false,
      prUrl: undefined,
    };

    // Select the right pipeline for this action
    const pipeline = getActionPipeline(params.action);

    // Derive steps from the pipeline definition by walking nodes and evaluating guards
    steps = sayHooksNeedReview(needsReview, deriveSteps(pipeline, initialCtx));
    initialCtx.steps = steps;

    emit('started');

    // Emit workflow:started thread event (only for thread-scoped operations)
    if (params.threadId) {
      void emitWorkflowEvent(params.userId, params.threadId, 'workflow:started', {
        workflowId,
        action: params.action,
        title: TITLES[params.action],
      });
    }

    // The process-wide in-memory gate and no journal (a workflow is not resumed
    // after a restart); `runId` names this workflow in the gate's slot holders.
    const pipelineOpts: PipelineRunOptions<GitPipelineContext> = {
      runId: workflowId,
      signal: abortController.signal,
      maxIterations: pipelineConfig?.maxIterations,
    };

    await runPipeline(pipeline, initialCtx, pipelineOpts)
      .then((result) => {
        if (result.outcome === 'completed') {
          emit('completed');
          const prUrl = result.ctx?.prUrl;
          activity?.succeed(prUrl ? { prUrl } : undefined);
          if (params.threadId) {
            void emitWorkflowEvent(params.userId, params.threadId, 'workflow:completed', {
              workflowId,
              action: params.action,
              status: 'completed',
            });
          }
        } else {
          emit('failed');
          activity?.fail(workflowFailure(result.error, steps));
          if (params.threadId) {
            void emitWorkflowEvent(params.userId, params.threadId, 'workflow:completed', {
              workflowId,
              action: params.action,
              status: 'failed',
              error: result.error || undefined,
            });
          }
        }
      })
      .catch((err) => {
        log.error('Workflow unexpected error', {
          namespace: 'git-workflow',
          workflowId,
          error: String(err),
        });
        emit('failed');
        activity?.fail(String(err));
        if (params.threadId) {
          void emitWorkflowEvent(params.userId, params.threadId, 'workflow:completed', {
            workflowId,
            action: params.action,
            status: 'failed',
            error: String(err),
          });
        }
      })
      .finally(() => {
        activeWorkflows.delete(params.contextId);
      });
  })().catch((err) => {
    // Catch errors from the async setup (e.g. getPipelineForProject failure)
    log.error('Workflow setup error', {
      namespace: 'git-workflow',
      workflowId,
      error: String(err),
    });
    activeWorkflows.delete(params.contextId);
    // The client was told the workflow started (it got the id back) and waits
    // for its end: without this its buttons stayed disabled until a reload.
    emitProgress(params.userId, params.contextId, workflowId, 'failed', params.action, []);
    activity?.fail(String(err));
  });

  return { workflowId };
}
