/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: adapter
 * @domain layer: application
 *
 * What every part of the factory's `ActionProvider` shares: the run's scope,
 * its mutable progress (`ProviderState`), its counters and the flow's settings.
 * What a part reaches outside the provider comes from its step capabilities.
 */

import {
  EMPTY_FACTORY_RUN_METRICS,
  type FactoryChangeKind,
  type FactoryRunMetrics,
} from '@funny/shared/contracts/factory';
import type { FactoryStageEnvironment } from '@funny/shared/contracts/factory-definition';
import type { IntegrateConfig } from '@funny/workflows';
import type { ActionResult } from '@funny/workflows/compiler';

import { metric } from '../../../../lib/telemetry.js';
import type { WaitCiOptions } from '../../github/index.js';
import type { StepCapabilities } from '../factory-step-capabilities/index.js';
import type { ClassifiedHead, FactoryRunScope, FailedProof, HeldProof } from './shared.js';

/** What one execution of a run's flow learns and changes as its steps act. */
interface ProviderState {
  /** Agent steps called so far (the legacy replay numbers them by call order). */
  agentSteps: number;
  /** Set while the run's next agent thread was being started when it was interrupted. */
  pendingLaunch: string | null;
  metrics: FactoryRunMetrics;
  /** The node a regenerable merge (D9) sends a conflict back to, once `merge` named one. */
  regenerating?: string;
  /**
   * The last proof this execution ran: its record (which commit), whether its
   * verdict allows a merge, and whether its check is on GitHub (auto-merge
   * needs it).
   */
  lastProof: HeldProof | null;
  /**
   * The last proof this execution ran, when it failed with a finding the agent
   * can fix; null once another verdict followed.
   */
  failedProof: FailedProof | null;
  /**
   * The implementer's completed turns in this execution (not the replayed
   * ones), and the last message of the newest.
   */
  agentTurns: { count: number; lastMessage: string | undefined };
  /**
   * What the server found in the last classified commit of the pull request:
   * its weakened tests and its risk class (change factory-agent-roles, D6).
   */
  classified: ClassifiedHead | null;
  /** Whether the run waits for or holds the merge slot (an early integration leaves it to the queue). */
  atMerge: boolean;
  /** The `wait_ci` options of the flow's last look, reused when the merge waits on a new head. */
  lastWaitCi: WaitCiOptions | null;
}

/** What the run's flow sets for its steps. */
export interface FlowSettings {
  /** `.funny/integrate.yaml` as the flow was loaded with it: what `integrate` regenerates and checks. */
  integrate: IntegrateConfig;
  /** The flow has an `integrate` step: a conflict `merge` sends back goes to it first. */
  integrates: boolean;
  /**
   * What each stage allows its agent (`stages` of `.funny/factory.yaml`, read
   * when the run started); null when the file limits no stage.
   */
  stages: Record<string, FactoryStageEnvironment> | null;
  /**
   * The kinds of change the flow's `regression_proof` step allows besides
   * `behavior` (its `change_kinds`): triage is asked for one only then.
   */
  changeKinds: readonly FactoryChangeKind[];
}

/** The run's scope, progress and the helpers every step uses. */
export interface ActionCore {
  scope: FactoryRunScope;
  /** The run's agent threads, in step order (the display list). */
  threadIds: string[];
  state: ProviderState;
  /** Add to the run's counters and store them with the run. */
  count(next: FactoryRunMetrics | null, attributes: Record<string, string>): Promise<void>;
  /** An agent step ended with `result`: counted when it was a completed turn, not a replayed one. */
  noteAgentTurn(result: ActionResult, replayed: boolean | undefined): void;
  /** Aborts when the run is stopped. */
  signal: AbortSignal;
  flow: FlowSettings;
}

export function createActionCore(
  caps: Pick<StepCapabilities, 'record'>,
  input: { signal: AbortSignal; flow: FlowSettings },
): ActionCore {
  const { record } = caps;
  const { scope, stored } = record;
  const state: ProviderState = {
    agentSteps: 0,
    pendingLaunch: stored.launchStartedAt,
    metrics: { ...EMPTY_FACTORY_RUN_METRICS, ...stored.metrics },
    lastProof: null,
    failedProof: null,
    agentTurns: { count: 0, lastMessage: undefined },
    classified: null,
    atMerge: false,
    lastWaitCi: null,
  };

  async function count(next: FactoryRunMetrics | null, attributes: Record<string, string>) {
    if (!next) return;
    state.metrics = next;
    metric('factory.integration_event', 1, {
      unit: '1',
      type: 'sum',
      attributes: { ...attributes, repo: scope.repo },
    });
    await record.write({ metrics: state.metrics });
  }

  return {
    scope,
    threadIds: [...stored.threadIds],
    state,
    count,
    noteAgentTurn: (result, replayed) => {
      if (!result.ok || replayed) return;
      state.agentTurns = { count: state.agentTurns.count + 1, lastMessage: result.output };
    },
    signal: input.signal,
    flow: input.flow,
  };
}
