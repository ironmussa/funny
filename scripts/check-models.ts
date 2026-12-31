#!/usr/bin/env bun
/**
 * Runs every formal concurrency model in `formal/` with `tla-ts` and verifies
 * that:
 *   1. All referenced source files and symbols still exist (drift check).
 *   2. Models marked `expect: 'pass'` pass with exit code 0.
 *   3. Models marked `expect: 'fail'` fail with exit code 12 and report the
 *      expected violated invariant.
 *
 * Each model runs in its own temporary working directory so TLC trace files
 * (`Program_TTrace_*.tla`) never pollute the repository.
 */
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

interface CodeRef {
  file: string;
  symbols: readonly string[];
}

interface ModelSpec {
  path: string;
  expect: 'pass' | 'fail';
  invariant: string;
  status: 'verified' | 'fixed-in-666' | 'fixed-in-681' | 'fixed' | 'open-issue';
  issue?: number;
  codeRefs: readonly CodeRef[];
}

const MODELS: readonly ModelSpec[] = [
  {
    path: 'formal/scheduler/occurrence-bug.tla.ts',
    expect: 'fail',
    invariant: 'oneRunPerOccurrence',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/automation-scheduler.ts',
        symbols: ['recordNextRun', 'takeOccurrence'],
      },
      {
        file: 'packages/server/src/services/schedules.ts',
        symbols: ['occurrenceTaken'],
      },
    ],
  },
  {
    path: 'formal/scheduler/occurrence-claims.tla.ts',
    expect: 'pass',
    invariant: 'oneRunPerOccurrence',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/automation-scheduler.ts',
        symbols: ['recordNextRun', 'takeOccurrence'],
      },
      {
        file: 'packages/server/src/services/automation-repository.ts',
        symbols: ['claimOccurrence', 'recordOccurrenceClaim'],
      },
    ],
  },
  {
    path: 'formal/scheduler/occurrence-monotonic.tla.ts',
    expect: 'pass',
    invariant: 'oneRunPerOccurrence',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/automation-scheduler.ts',
        symbols: ['recordNextRun'],
      },
    ],
  },
  {
    path: 'formal/scheduler/stale-pattern.tla.ts',
    expect: 'pass',
    invariant: 'everyNewOccurrenceRuns, noRunOnOldSchedule',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/automation-scheduler.ts',
        symbols: ['rescheduleAutomation', 'recordNextRun', 'replaceStaleJob'],
      },
    ],
  },
  {
    path: 'formal/factory/batch-stopped.tla.ts',
    expect: 'fail',
    invariant: 'stoppedNeverMerges',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/factory/landing/factory-batch-leader.ts',
        symbols: ['stillAsTested'],
      },
    ],
  },
  {
    path: 'formal/factory/batch-stopped-fixed.tla.ts',
    expect: 'pass',
    invariant: 'stoppedNeverMerges',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/factory/landing/factory-merge-queue.ts',
        symbols: ['stillAsTested', 'async function land', 'deps.left'],
      },
      {
        file: 'packages/server/src/services/factory/engine/factory-queue-port.ts',
        symbols: ['stillInFlight', 'IN_FLIGHT_STATES'],
      },
    ],
  },
  {
    path: 'formal/factory/stop-revived.tla.ts',
    expect: 'fail',
    invariant: 'stopIsFinal',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/factory/engine/factory-pr-comment-sweep.ts',
        symbols: ['reopen'],
      },
    ],
  },
  {
    path: 'formal/factory/stop-revived-fixed.tla.ts',
    expect: 'pass',
    invariant: 'stopIsFinal',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/factory/runs/factory-runs-model.ts',
        symbols: ['REOPEN_STATES', 'RETRYABLE_STATES', 'reopenQueued', 'retryQueued'],
      },
      {
        file: 'packages/server/src/services/factory/runs/factory-runs-parked.ts',
        symbols: ['retry ? RETRYABLE_STATES : REOPEN_STATES'],
      },
    ],
  },
  {
    path: 'formal/runners/deleted-sandbox-runner.tla.ts',
    expect: 'fail',
    invariant: 'sandboxNeverGetsPat',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/runner-manager.ts',
        symbols: ['removeRunner', 'removeRunnerForUser'],
      },
    ],
  },
  {
    path: 'formal/runners/deleted-sandbox-runner-fixed.tla.ts',
    expect: 'pass',
    invariant: 'sandboxNeverGetsPat',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/data-scope.ts',
        symbols: ['registeredRunner', 'touchesGithubSecret'],
      },
      {
        file: 'packages/server/src/services/runner-scope.ts',
        symbols: ['runnersDeleted', 'onRunnersDeleted', 'runnerCache'],
      },
      {
        file: 'packages/server/src/services/grpc/session-registry.ts',
        symbols: ['revoke'],
      },
      {
        file: 'packages/server/src/services/grpc/operations-handler.ts',
        symbols: ['isActive'],
      },
    ],
  },
  {
    path: 'formal/runners/deleted-sandbox-runner-other-instance.tla.ts',
    expect: 'fail',
    invariant: 'sandboxNeverGetsPat',
    status: 'fixed',
    codeRefs: [
      {
        file: 'packages/server/src/services/data-scope.ts',
        symbols: ['assertRunnerDataScope', 'registeredRunner'],
      },
      {
        file: 'packages/server/src/services/runner-scope.ts',
        symbols: ['versionSyncWindowMs', 'syncRunnerPolicyVersion'],
      },
    ],
  },
  {
    path: 'formal/runners/deleted-sandbox-runner-other-instance-fixed.tla.ts',
    expect: 'pass',
    invariant: 'sandboxNeverGetsHostSecret',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/data-scope.ts',
        symbols: [
          'const runner = await registeredRunner(runnerId)',
          'const { boundThread } = runner',
        ],
      },
      {
        file: 'packages/server/src/services/runner-scope.ts',
        symbols: ['knownSandboxes', 'noteSandbox', 'sandboxThreadOfRunner'],
      },
      {
        file: 'packages/server/src/services/project-secrets.ts',
        symbols: ['deps.sandboxThreadOfRunner(runnerId)'],
      },
    ],
  },
  {
    path: 'formal/runners/scope-cache-bump.tla.ts',
    expect: 'pass',
    invariant: 'noStaleAllowServed',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/runner-scope.ts',
        symbols: [
          'invalidateRunnerScope',
          'syncRunnerPolicyVersion',
          'currentRunnerPolicyVersion',
          'localEpoch',
        ],
      },
    ],
  },
  {
    path: 'formal/runners/scope-cache-bump-ok.tla.ts',
    expect: 'pass',
    invariant: 'noStaleAllowServed',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/runner-scope.ts',
        symbols: ['invalidateRunnerScope'],
      },
    ],
  },
  {
    path: 'formal/runners/thread-route-tag.tla.ts',
    expect: 'pass',
    invariant: 'cachedRouteIsCurrentPolicy',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/modules/threads/infrastructure/runner-adapters.ts',
        symbols: ['resolveWith', 'syncRunnerPolicyVersion'],
      },
      {
        file: 'packages/server/src/services/runner-resolver.ts',
        symbols: ['cacheThreadRunner', 'cachedThreadRunner', 'currentRunnerPolicyVersion'],
      },
    ],
  },
  {
    path: 'formal/runtime/orch-unconditional-delete.tla.ts',
    expect: 'fail',
    invariant: 'noOrphan',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/core/src/agents/orchestrator.ts',
        symbols: ['stopAgent', 'startAgent'],
      },
    ],
  },
  {
    path: 'formal/runtime/orch-unconditional-delete-fixed.tla.ts',
    expect: 'pass',
    invariant: 'noOrphan, stopIsReported',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/core/src/agents/orchestrator.ts',
        symbols: [
          'stopAgent',
          'killForRestart',
          '(this.activeAgents.get(threadId) ?? proc) !== proc',
        ],
      },
    ],
  },
  {
    path: 'formal/runtime/orch-overlapping-starts.tla.ts',
    expect: 'fail',
    invariant: 'noOrphan',
    status: 'fixed',
    codeRefs: [
      {
        file: 'packages/core/src/agents/orchestrator.ts',
        symbols: ['startAgent', 'killForRestart'],
      },
      {
        file: 'packages/runtime/src/services/thread-service/messaging.ts',
        symbols: ['isAgentStarting'],
      },
    ],
  },
  {
    path: 'formal/runtime/orch-overlapping-starts-fixed.tla.ts',
    expect: 'pass',
    invariant: 'noOrphan',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/core/src/agents/orchestrator.ts',
        symbols: ['await this.killForRestart(threadId, live)', 'live && !live.exited'],
      },
    ],
  },
  {
    path: 'formal/runtime/port-allocation.tla.ts',
    expect: 'fail',
    invariant: 'distinctPorts',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/core/src/ports/index.ts',
        symbols: ['allocatePorts'],
      },
    ],
  },
  {
    path: 'formal/runtime/port-allocation-fixed.tla.ts',
    expect: 'pass',
    invariant: 'distinctPorts',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/core/src/ports/index.ts',
        symbols: ['onePortStepAtATime', 'allocateAndWritePorts', 'collectSiblingPorts'],
      },
    ],
  },
  {
    path: 'formal/runtime/stale-stop-handler.tla.ts',
    expect: 'fail',
    invariant: 'runOutcomeIsOwn',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/runtime/src/services/agent-event-router.ts',
        symbols: ['agent:stopped', 'emitAgentCompleted'],
      },
    ],
  },
  {
    path: 'formal/runtime/stale-stop-handler-fixed.tla.ts',
    expect: 'pass',
    invariant: 'runOutcomeIsOwn, statusMatches',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/runtime/src/services/agent-event-router.ts',
        symbols: ['supersededRun', 'stoppingRun', 'emitAgentCompleted', 'completedEmitted'],
      },
      {
        file: 'packages/runtime/src/services/agent-state.ts',
        symbols: ['runGeneration', 'clearRunState', 'noteStopping'],
      },
    ],
  },
  {
    path: 'formal/runtime/stop-during-start.tla.ts',
    expect: 'fail',
    invariant: 'stopHonoured',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/runtime/src/services/agent-lifecycle.ts',
        symbols: ['startAgentImpl', 'stopAgentImpl'],
      },
    ],
  },
  {
    path: 'formal/runtime/stop-during-start-fixed.tla.ts',
    expect: 'pass',
    invariant: 'stopHonoured',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/runtime/src/services/agent-lifecycle.ts',
        symbols: ['startsInFlight', 'stopAgentImpl', 'checkpoint()', 'start.settled'],
      },
    ],
  },
  {
    path: 'formal/threads/held-cap.tla.ts',
    expect: 'fail',
    invariant: 'capHolds',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-messages/thread-message-service.ts',
        symbols: ['send'],
      },
    ],
  },
  {
    path: 'formal/threads/held-cap-fixed.tla.ts',
    expect: 'pass',
    invariant: 'capHolds',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-messages/thread-message-service.ts',
        symbols: ['oneSendAtATime', 'limitRefusal'],
      },
    ],
  },
  {
    path: 'formal/threads/idle-sweep.tla.ts',
    expect: 'fail',
    invariant: 'noStopUnderRunningAgent',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-sandboxes/idle-sweeper.ts',
        symbols: ['sweep'],
      },
    ],
  },
  {
    path: 'formal/threads/idle-sweep-fixed.tla.ts',
    expect: 'pass',
    invariant: 'noStopUnderRunningAgent, noStopRightAfterUse',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-sandboxes/idle-sweeper.ts',
        symbols: ['idleSince'],
      },
      {
        file: 'packages/server/src/services/thread-sandboxes/thread-sandbox-store.ts',
        symbols: ['stillIdle', 'ACTIVE_THREAD_STATUSES'],
      },
    ],
  },
  {
    path: 'formal/threads/queue-cancel.tla.ts',
    expect: 'fail',
    invariant: 'cancelledNeverDelivered',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/message-queue-repository.ts',
        symbols: ['dequeue', 'cancel'],
      },
    ],
  },
  {
    path: 'formal/threads/queue-cancel-fixed.tla.ts',
    expect: 'pass',
    invariant: 'cancelledNeverDelivered, deliveredOnce',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/message-queue-repository.ts',
        symbols: ['dequeue', 'cancel', 'returning'],
      },
    ],
  },
  {
    path: 'formal/threads/sandbox-put.tla.ts',
    expect: 'fail',
    invariant: 'noLeakedMachine',
    status: 'fixed-in-681',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-sandboxes/thread-sandbox-service.ts',
        symbols: ['createEnqueue', 'replaceableRow', 'acquireMachine'],
      },
      {
        file: 'packages/server/src/services/thread-sandboxes/thread-sandbox-store.ts',
        symbols: ['onConflictDoUpdate', 'ofGeneration'],
      },
    ],
  },
  {
    path: 'formal/threads/sandbox-put-fixed.tla.ts',
    expect: 'pass',
    invariant: 'noLeakedMachine',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/thread-sandboxes/thread-sandbox-service.ts',
        symbols: ['createEnqueue', 'replaceableRow', 'acquireMachine'],
      },
      {
        file: 'packages/server/src/services/thread-sandboxes/thread-sandbox-store.ts',
        symbols: ['onConflictDoUpdate', 'ofGeneration'],
      },
    ],
  },
  {
    path: 'formal/threads/secret-siblings.tla.ts',
    expect: 'fail',
    invariant: 'someCardOpen',
    status: 'fixed-in-666',
    codeRefs: [
      {
        file: 'packages/server/src/services/secret-requests/service.ts',
        symbols: ['create'],
      },
    ],
  },
  {
    path: 'formal/threads/secret-siblings-fixed.tla.ts',
    expect: 'pass',
    invariant: 'someCardOpen',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/secret-requests/service.ts',
        symbols: ['oneAskAtATime', 'reaskPending', 'cancelSiblings'],
      },
    ],
  },
  {
    path: 'formal/connections/renewal-lease.tla.ts',
    expect: 'pass',
    invariant: 'endsOnlyWhenTokensWereLost',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/github-app/connections.ts',
        symbols: ['takeLease', 'renewed', 'renewalRefused', 'releaseLease'],
      },
      {
        file: 'packages/server/src/services/mcp-connections/store.ts',
        symbols: ['takeLease', 'renewed', 'renewalRefused', 'unreachable'],
      },
    ],
  },
  {
    path: 'formal/connections/refused-old-token.tla.ts',
    expect: 'fail',
    invariant: 'connectionSurvives',
    status: 'fixed',
    codeRefs: [
      {
        file: 'packages/server/src/services/github-app/connections.ts',
        symbols: ['tokenRefused', 'renewed'],
      },
    ],
  },
  {
    path: 'formal/connections/refused-old-token-fixed.tla.ts',
    expect: 'pass',
    invariant: 'connectionSurvives',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/server/src/services/github-app/connections.ts',
        symbols: ['tokenRefused', 'renewed'],
      },
    ],
  },
  {
    path: 'formal/threads/sandbox-backup-restore.tla.ts',
    expect: 'pass',
    invariant: 'copyKeepsTheWork',
    status: 'verified',
    codeRefs: [
      {
        file: 'packages/runtime/src/services/sandbox-backup-git.ts',
        symbols: ['pushSandboxBackup', 'restoreSandboxBackup'],
      },
      {
        file: 'packages/server/src/services/thread-sandboxes/sandbox-thread.ts',
        symbols: ['prepareRecovery', 'recoveryTarget', 'checkRetryable'],
      },
    ],
  },
];

const REPO_ROOT = resolve(import.meta.dir, '..');
const TLA_CLI = resolve(REPO_ROOT, 'node_modules/tla-ts/dist/cli.js');
// One model per core, bounded because each one starts its own checker process.
const CONCURRENCY = Math.min(8, Math.max(4, availableParallelism()));

interface ModelResult {
  spec: ModelSpec;
  ok: boolean;
  detail: string;
  durationMs: number;
}

function checkCodeRefs(spec: ModelSpec): string[] {
  const errors: string[] = [];
  for (const ref of spec.codeRefs) {
    const abs = resolve(REPO_ROOT, ref.file);
    let content: string;
    try {
      content = readFileSync(abs, 'utf8');
    } catch {
      errors.push(`missing referenced file: ${ref.file}`);
      continue;
    }
    for (const sym of ref.symbols) {
      if (!content.includes(sym)) {
        errors.push(`missing symbol "${sym}" in ${ref.file}`);
      }
    }
  }
  return errors;
}

function evaluateOutcome(
  spec: ModelSpec,
  exitCode: number,
  output: string,
  durationMs: number,
): ModelResult {
  if (spec.expect === 'pass') {
    const ok = exitCode === 0;
    return {
      spec,
      ok,
      detail: ok
        ? `pass (${spec.invariant})`
        : `expected pass (exit 0), got exit ${exitCode}:\n${output.slice(-600)}`,
      durationMs,
    };
  }
  const ok = exitCode === 12 && output.includes(`Invariant ${spec.invariant} is violated`);
  const tag = spec.issue ? `open #${spec.issue}` : spec.status;
  return {
    spec,
    ok,
    detail: ok
      ? `violated ${spec.invariant} as expected (${tag})`
      : `expected exit 12 violating "${spec.invariant}", got exit ${exitCode}:\n${output.slice(-600)}`,
    durationMs,
  };
}

async function runModel(spec: ModelSpec): Promise<ModelResult> {
  const started = performance.now();
  const refErrors = checkCodeRefs(spec);
  if (refErrors.length > 0) {
    return {
      spec,
      ok: false,
      detail: `code-ref drift: ${refErrors.join('; ')}`,
      durationMs: performance.now() - started,
    };
  }

  const workDir = mkdtempSync(join(tmpdir(), 'funny-tla-'));
  try {
    // Copy the model into workDir because tla-ts writes Program_TTrace_*.tla
    // beside the input file path.
    const stagedModel = join(workDir, basename(spec.path));
    copyFileSync(resolve(REPO_ROOT, spec.path), stagedModel);
    const proc = Bun.spawn(['node', TLA_CLI, stagedModel], {
      cwd: workDir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return evaluateOutcome(spec, exitCode, `${stdout}\n${stderr}`, performance.now() - started);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function runPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await fn(items[current]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const filter = process.argv[2];
const selected = filter ? MODELS.filter((m) => m.path.includes(filter)) : MODELS;
if (selected.length === 0) {
  console.error(`No models matched filter "${filter}"`);
  process.exit(1);
}

const startedAll = performance.now();
const results = await runPool(selected, CONCURRENCY, runModel);
let failures = 0;

for (const res of results) {
  const icon = res.ok ? 'PASS' : 'FAIL';
  const secs = (res.durationMs / 1000).toFixed(1);
  console.log(`[${icon}] ${res.spec.path} (${secs}s) — ${res.detail}`);
  if (!res.ok) failures += 1;
}

const totalSecs = ((performance.now() - startedAll) / 1000).toFixed(1);
console.log(
  `\nChecked ${results.length} formal model(s) in ${totalSecs}s: ${results.length - failures} passed, ${failures} failed.`,
);

if (failures > 0) {
  process.exit(1);
}
