import { setup } from 'xstate';

import { statusWriteGuards } from './status-transitions.js';

/** The events the machine accepts. */
interface AutomationRunMachineTypes {
  events: {
    type:
      | 'AGENT_STARTED'
      | 'OPEN_ISSUES'
      | 'ASK_AGAIN'
      | 'COMPLETE'
      | 'FAIL'
      | 'RESUME'
      | 'RETRY_ISSUES';
  };
}

export type AutomationRunState = 'checking' | 'running' | 'opening' | 'completed' | 'failed';

/**
 * Automation run lifecycle. Enforced by the server's automation repository on
 * every status write.
 *
 *   checking ──AGENT_STARTED──▶ running    (the check found something new)
 *   checking ──COMPLETE──▶ completed       (nothing new: no agent)
 *   checking ──FAIL──▶ failed              (the check did not work, or was lost)
 *   running ──COMPLETE──▶ completed
 *   running ──FAIL──▶ failed
 *   running ──OPEN_ISSUES──▶ opening      (the agent answered: one server opens its issues)
 *   opening ──ASK_AGAIN──▶ running      (its answer was not valid: the agent is asked once more)
 *   opening ──COMPLETE──▶ completed
 *   opening ──FAIL──▶ failed
 *   failed ──RESUME──▶ running          (its agent was interrupted, and completed when its owner went on)
 *   failed ──RETRY_ISSUES──▶ opening    (its issues could not be opened, and its owner asks again)
 *
 * A run of an automation without a check starts as `running`; one that could
 * not start at all is inserted as `failed`.
 */
const automationRunMachine = setup({
  // SAFETY: xstate's `types` is a type-only carrier; the empty object is never read at runtime.
  types: {} as AutomationRunMachineTypes,
}).createMachine({
  id: 'automationRun',
  initial: 'checking',
  states: {
    checking: { on: { AGENT_STARTED: 'running', COMPLETE: 'completed', FAIL: 'failed' } },
    running: { on: { OPEN_ISSUES: 'opening', COMPLETE: 'completed', FAIL: 'failed' } },
    opening: { on: { ASK_AGAIN: 'running', COMPLETE: 'completed', FAIL: 'failed' } },
    completed: { type: 'final' },
    failed: { on: { RESUME: 'running', RETRY_ISSUES: 'opening' } },
  },
});

/** The states each run state may be written from. */
export const AUTOMATION_RUN_WRITTEN_FROM =
  statusWriteGuards<AutomationRunState>(automationRunMachine);

/** A run that has not ended. */
export const OPEN_AUTOMATION_RUN_STATES: readonly AutomationRunState[] = [
  'checking',
  'running',
  'opening',
];
