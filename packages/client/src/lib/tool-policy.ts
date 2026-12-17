/**
 * The tool policy a new thread is created with (openspec `agent-tool-policy`):
 * which policies the compose form offers, and why one is not available. The
 * runner enforces the policy; this only keeps the form from offering a choice
 * the thread could not start with.
 */

import { TOOL_POLICY_PROVIDERS, type ToolPolicyId } from '@funny/shared/tool-policy';

/** i18n keys of the policies' names, by id. */
export const TOOL_POLICY_LABELS: Record<ToolPolicyId, string> = {
  default: 'toolPolicy.default',
  orchestrator: 'toolPolicy.orchestrator',
};

/** What the compose form has chosen so far that decides which policies it can offer. */
export interface ToolPolicyContext {
  provider?: string;
  /** The new thread's runtime: `local`, `remote` or `sandbox`. */
  runtime?: string;
}

/**
 * The i18n key of why the Orchestrator policy cannot be chosen, or null when it
 * can: funny holds only Claude to it, and a sandbox thread's row stores no policy.
 */
export function orchestratorUnavailableReason(context: ToolPolicyContext): string | null {
  if (context.runtime === 'sandbox') return 'toolPolicy.orchestratorNoSandbox';
  if (!TOOL_POLICY_PROVIDERS.some((provider) => provider === context.provider)) {
    return 'toolPolicy.orchestratorNeedsClaude';
  }
  return null;
}

/** The policy the thread is created with: the chosen one, or Default when it is not available. */
export function effectiveToolPolicy(
  chosen: ToolPolicyId | undefined,
  context: ToolPolicyContext,
): ToolPolicyId {
  if (chosen !== 'orchestrator') return 'default';
  return orchestratorUnavailableReason(context) ? 'default' : 'orchestrator';
}
