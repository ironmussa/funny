/**
 * @domain subdomain: Issue Factory
 * @domain subdomain-type: core
 * @domain type: domain-service
 * @domain layer: application
 *
 * The `spec` step of a factory flow (openspec factory-spec-node, D2): after
 * triage, it decides from what the run stores whether the run goes on or
 * waits for a spec.
 *
 * - Triage left nothing open (`ready`, `none`): it passes, and no agent runs.
 * - A member approved the run's spec: it passes; the implementer already has
 *   the spec as `{{spec}}`, and triage's stored contract is the spec's.
 * - Triage answered `needs_spec` and no spec is approved: the run parks in
 *   `needs_spec`, holding no slot, and its spec writer starts with the agent
 *   the step resolved (stored on the run, for a writer started again outside
 *   the flow). Not ok: the flow stops here, and the run is admitted again
 *   once a member approves the spec.
 *
 * The step never approves anything: approval is a member's, from the browser.
 */

import type { FactoryRunSpec, FactoryTriage } from '@funny/shared/contracts/factory';
import type { ActionResult, SpecOpts } from '@funny/workflows/compiler';
import type { Result } from 'neverthrow';

/** The agent the spec writer runs with, as the step resolved it. */
export type SpecAgent = NonNullable<FactoryRunSpec['agent']>;

export interface FactorySpecStepDeps {
  /** What the run knows of its triage now (this attempt's answer, or the stored one). */
  triage(): FactoryTriage | null;
  /** Whether a member approved the run's spec. */
  approved(): boolean;
  /**
   * Resolve the spec writer's agent (the factory's choice, the step's options,
   * the project's); the error says why it must not start (openspec factory-stage-agents).
   */
  agent(opts: SpecOpts): Promise<Result<SpecAgent, string>>;
  /** Park the run in `needs_spec` (a compare-and-set on the stored state, ignored once stopped). */
  park(): Promise<void>;
  /** Start the spec writer with `agent` (best effort; logged by the host). */
  start(agent: SpecAgent): Promise<void>;
}

/** What the step decides from the stored run, before anything is written. */
type SpecStepDecision = 'approved' | 'nothing-open' | 'park';

/** The decision table of D2, as a pure function of what the run stores. */
function specStepDecision(triage: FactoryTriage | null, approved: boolean): SpecStepDecision {
  if (approved) return 'approved';
  return triage?.decision === 'needs_spec' ? 'park' : 'nothing-open';
}

export function createFactorySpecStep(deps: FactorySpecStepDeps) {
  return {
    /** The `spec` step. */
    async spec(opts: SpecOpts): Promise<ActionResult> {
      const triage = deps.triage();
      const decision = specStepDecision(triage, deps.approved());
      if (decision === 'approved') {
        return { ok: true, output: 'approved', metadata: { spec: 'approved' } };
      }
      if (decision === 'nothing-open') {
        return { ok: true, output: 'none', metadata: { spec: 'none' } };
      }
      const open = triage?.decisions?.length ?? 0;
      const agent = await deps.agent(opts);
      if (agent.isErr()) return { ok: false, error: agent.error };
      await deps.park();
      await deps.start(agent.value);
      return {
        ok: false,
        error: `The issue leaves ${open} product decision${open === 1 ? '' : 's'} open: a spec is being written.`,
        metadata: { outcome: 'needs_spec', decision: 'needs_spec' },
      };
    },
  };
}
