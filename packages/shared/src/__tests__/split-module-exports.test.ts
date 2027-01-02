/**
 * The modules split by #542 (types.ts, db/schema.sqlite.ts,
 * repositories/message-repository.ts) re-export what
 * moved into their sub-modules. These lists pin the runtime exports of each
 * entry point, so a missed re-export (or an internal helper that leaks out)
 * fails here instead of in a consumer's build. The lint test keeps the
 * modules (and the files they were split into) under the size rules.
 */
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import * as schemaSqlite from '../db/schema.sqlite.js';
import { createMessageRepository } from '../repositories/message-repository.js';
import * as types from '../types.js';
import { createTestDb } from './helpers/test-db.js';

describe('split shared entry points keep their exports', () => {
  test('@funny/shared (types.ts)', () => {
    expect(Object.keys(types).sort()).toEqual([
      'AUTO_CONTINUE_MESSAGE_AUTHOR',
      'AUTO_RESUME_MESSAGE_AUTHOR',
      'DEFAULT_PROVIDER_RESOURCE_DESCRIPTOR',
      'DESKTOP_HOLD_MS',
      'FILE_MUTATING_TOOLS',
      'HOOK_TYPES',
      'PROVIDER_RESOURCE_DESCRIPTORS',
      'RUNNER_AGENT_EVENT_TYPE_PATTERN',
      'agentExecutionProfileConfigSchema',
      'agentExecutionProfileProviderSchema',
      'buildAgentExecutionProfileEnv',
      'claudeExecutionProfileConfigSchema',
      'collectSessionChanges',
      'createAgentExecutionProfileSchema',
      'getProviderResourceDescriptor',
      'isErrorDiagnostic',
      'isRunnerAgentEventType',
      'isRunnerPromptAuthor',
      'latestSessionChanges',
      'relativizePath',
      'resourceUsableByProvider',
      'threadBrowserSessionId',
      'threadIdFromBrowserSessionId',
      'toAgentExecutionProfileResponse',
      'toolCallFilePath',
      'updateAgentExecutionProfileSchema',
      'updateProjectAgentProfileBindingSchema',
      'wholeImages',
    ]);
  });

  test('@funny/shared/db/schema-sqlite', () => {
    expect(Object.keys(schemaSqlite).sort()).toEqual([
      'account',
      'activities',
      'agentExecutionProfiles',
      'agentTemplates',
      'artifactAnswers',
      'artifactLinks',
      'artifacts',
      'autoModelTurns',
      'automationFindings',
      'automationOccurrenceClaims',
      'automationRuns',
      'automations',
      'codeTours',
      'designs',
      'factoryAccountPauses',
      'factoryAccountUsage',
      'factoryApprovalRequests',
      'factoryBatchAttempts',
      'factoryBatches',
      'factoryBenchmarkRuns',
      'factoryBenchmarkTrials',
      'factoryFlakyTests',
      'factoryFlowSetups',
      'factoryGateAnswers',
      'factoryGateOutcomes',
      'factoryIncidents',
      'factoryLanes',
      'factoryMergeChecks',
      'factoryPrComments',
      'factoryRunFindings',
      'factoryRunWakes',
      'factoryRuns',
      'factoryScores',
      'factorySettings',
      'factoryTriggers',
      'factoryWebhookDeliveries',
      'githubConnections',
      'githubInstallRequests',
      'infraConnections',
      'instanceSettings',
      'invitation',
      'inviteLinks',
      'jobs',
      'mcpConnections',
      'member',
      'messageQueue',
      'messageSearchText',
      'messages',
      'organization',
      'pendingPermissionRequests',
      'permissionRules',
      'personalAccessTokens',
      'pipelineRuns',
      'pipelines',
      'projectAgentProfileBindings',
      'projectLocalPaths',
      'projectMemberConfig',
      'projectMembers',
      'projectRunnerSettings',
      'projectSandboxSettings',
      'projectSecrets',
      'projects',
      'pulseIndex',
      'pulsePendingEvents',
      'pulseSettings',
      'pushSubscriptions',
      'repoAutomationSyncs',
      'repoAutomations',
      'resourceGrants',
      'runnerEnrollments',
      'runnerEventReceipts',
      'runnerOperationIdempotency',
      'runnerPolicyVersion',
      'runnerProjectAssignments',
      'runnerProvisionTokens',
      'runnerTasks',
      'runners',
      'sandboxCapacity',
      'sandboxQueue',
      'sandboxTemplates',
      'secretRequests',
      'session',
      'stageHistory',
      'startupCommands',
      'teamProjects',
      'threadComments',
      'threadCrews',
      'threadEvents',
      'threadMessages',
      'threadSandboxes',
      'threadSessions',
      'threadShares',
      'threadSpawnRequests',
      'threads',
      'toolCalls',
      'user',
      'userProfiles',
      'userUiState',
      'verification',
      'watchers',
      'workflowConcurrencyLeases',
      'workflowConcurrencyWaiters',
      'workflowNodeExecutions',
      'workflowRunApprovals',
      'workflowRunExecutions',
      'workflowRuns',
      'worktreeCleanupSettings',
    ]);
  });

  test('createMessageRepository returns the same methods', () => {
    const repo = createMessageRepository(createTestDb());
    expect(Object.keys(repo).sort()).toEqual([
      'copyThreadPrefix',
      'deleteMessagesAfter',
      'enrichMessages',
      'getMessageImages',
      'getThreadMessages',
      'getThreadWithMessages',
      'insertMessage',
      'searchMessages',
      'updateMessage',
    ]);
    for (const method of Object.values(repo)) expect(typeof method).toBe('function');
  });
});

const ROOT = join(import.meta.dir, '..', '..', '..', '..');

/** First Bun with `bun lint` (as scripts/bun-lint.ts); CI's test jobs pin an older one. */
const HAS_BUN_LINT = Bun.semver.order(Bun.version, '1.4.6') >= 0;

const SPLIT_PATHS = [
  'packages/shared/src/types.ts',
  'packages/shared/src/types',
  'packages/shared/src/db/schema.sqlite.ts',
  'packages/shared/src/db/schema-sqlite',
  'packages/shared/src/repositories/message-repository.ts',
  'packages/shared/src/repositories/message-repository',
];

describe('split shared modules stay under the size rules (#542)', () => {
  test.skipIf(!HAS_BUN_LINT)(
    'no eslint(max-lines) or eslint(max-lines-per-function) warning',
    () => {
      const run = Bun.spawnSync(
        [
          process.execPath,
          join(ROOT, 'scripts', 'bun-lint.ts'),
          '--format',
          'agent',
          ...SPLIT_PATHS,
        ],
        { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
      );
      const out = `${run.stdout.toString()}${run.stderr.toString()}`;
      // A non-zero exit with no diagnostic means the linter did not run.
      const linted = /^\S+:\d+:\d+: (warning|error) /m.test(out);
      if (run.exitCode !== 0 && !linted) throw new Error(`bun lint failed:\n${out.slice(0, 2000)}`);
      const sizeWarnings = out
        .split('\n')
        .filter((line) => /eslint\(max-lines(-per-function)?\)/.test(line));
      expect(sizeWarnings).toEqual([]);
    },
    120_000,
  );
});
