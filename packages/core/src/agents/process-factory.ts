/**
 * Default multi-provider process factory.
 *
 * Uses a registry map to route to the correct process class based on `opts.provider`.
 * Reusable by both the server (AgentRunner) and the pipeline service.
 *
 * To add a new provider:
 *   1. Create a class implementing IAgentProcess
 *   2. Call `registerProvider('name', MyProcess)` before creating agents
 */

import type { AgentProvider, PermissionApprovalCapability } from '@funny/shared';
import { retiredProviderProblem } from '@funny/shared/models';
import {
  ACP_MANIFESTS,
  GATEABLE_ACP_PROVIDER_IDS,
  type GateableAcpProvider,
} from '@funny/shared/provider-manifests';

import { AntigravityACPProcess } from './antigravity-acp.js';
import { CodexProcess } from './codex-process.js';
import { CursorACPProcess } from './cursor-acp.js';
import { GeminiACPProcess } from './gemini-acp.js';
import { GrokACPProcess } from './grok-acp.js';
import type { IAgentProcessFactory, IAgentProcess, AgentProcessOptions } from './interfaces.js';
import { LLMApiProcess } from './llm/llm-api-process.js';
import { OpenCodeACPProcess } from './opencode-acp.js';
import { PiSDKProcess } from './pi-sdk.js';
import { SDKClaudeProcess } from './sdk-claude.js';

export type ProcessConstructor = new (opts: AgentProcessOptions) => IAgentProcess;
function isAcpCliProvider(id: string): id is GateableAcpProvider {
  // Own keys only: an external provider id such as `constructor` is not a built-in.
  return Object.hasOwn(ACP_BUILTIN_PROCESSES, id);
}

// Always-on providers: Claude (its SDK) and Codex (its app server) are never gated; the
// non-ACP bundled backends aren't part of the lean-core ACP toggle.
const ALWAYS_ON_PROVIDERS: ReadonlyArray<readonly [string, ProcessConstructor]> = [
  ['claude', SDKClaudeProcess],
  ['codex', CodexProcess],
  ['llm-api', LLMApiProcess],
  ['pi', PiSDKProcess],
];

// The gateable ACP built-ins, keyed by id.
const ACP_BUILTIN_PROCESSES: Record<GateableAcpProvider, ProcessConstructor> = {
  gemini: GeminiACPProcess,
  cursor: CursorACPProcess,
  opencode: OpenCodeACPProcess,
  antigravity: AntigravityACPProcess,
  grok: GrokACPProcess,
};

/**
 * Resolve which ACP CLI built-in providers are active from `FUNNY_PROVIDERS`
 * (comma-separated ids). Unset/empty → all gateable built-ins. Unknown /
 * non-gateable entries are ignored (Claude/Codex are always on regardless).
 * This is the lean-core toggle: "don't register every provider by default."
 */
export function resolveActiveAcpProviders(
  raw: string | undefined = process.env.FUNNY_PROVIDERS,
): GateableAcpProvider[] {
  if (!raw || !raw.trim()) return [...GATEABLE_ACP_PROVIDER_IDS];
  const requested = new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return GATEABLE_ACP_PROVIDER_IDS.filter((id) => requested.has(id));
}

/** Build the initial registry: always-on providers + the active ACP built-ins. */
function buildProviderRegistry(): Map<string, ProcessConstructor> {
  const registry = new Map<string, ProcessConstructor>(ALWAYS_ON_PROVIDERS);
  for (const id of resolveActiveAcpProviders()) {
    registry.set(id, ACP_BUILTIN_PROCESSES[id]);
  }
  return registry;
}

const providerRegistry = buildProviderRegistry();

/**
 * Capability advertised by the effective process factory. The runtime sends
 * this with status data so the client presents the approval control the
 * selected transport can resume: Codex answers approvals on its live
 * app-server connection (`CodexProcess.respondToPermission`), and a gated ACP
 * provider answers the agent's `session/request_permission` on its live
 * connection (`GenericACPProcess.respondToPermission`). The wire tag stays
 * `codex-acp` for history and older runners.
 */
export function resolvePermissionApprovalCapability(
  provider: AgentProvider,
): PermissionApprovalCapability | undefined {
  if (provider === 'codex' || isGatedAcpProvider(provider)) {
    return { kind: 'structured', transport: 'codex-acp' };
  }
  return undefined;
}

function isGatedAcpProvider(provider: AgentProvider): boolean {
  if (!isAcpCliProvider(provider)) return false;
  return (ACP_MANIFESTS[provider].quirks.permissionModel ?? 'gated') === 'gated';
}

/** Register a new provider process class at runtime. */
export function registerProvider(name: string, ctor: ProcessConstructor): void {
  providerRegistry.set(name, ctor);
}

/** Remove a runtime-registered provider. Returns true if it was registered. */
export function unregisterProvider(name: string): boolean {
  return providerRegistry.delete(name);
}

/** The ACP built-in providers currently active (registered). Drives the
 *  advertisement so the client picker can hide gated-off built-ins (lean-core). */
export function getActiveBuiltinProviders(): GateableAcpProvider[] {
  return GATEABLE_ACP_PROVIDER_IDS.filter((id) => providerRegistry.has(id));
}

/** Enable a gated-off built-in ACP provider live (no restart). False if `id`
 *  is not a known ACP built-in. */
export function enableBuiltinProvider(id: string): boolean {
  if (!isAcpCliProvider(id)) return false;
  registerProvider(id, ACP_BUILTIN_PROCESSES[id]);
  return true;
}

/** Disable a built-in ACP provider live (no restart). Idempotent: returns
 *  false ONLY when `id` is not a known ACP built-in — disabling one that is
 *  already gated off still returns true (the caller's intent is satisfied).
 *  Returning `unregisterProvider`'s "was it present" result here would surface
 *  a spurious 400 in the toggle route when the registry is already in the
 *  requested state (e.g. after a restart restored a lean set). */
export function disableBuiltinProvider(id: string): boolean {
  if (!isAcpCliProvider(id)) return false;
  unregisterProvider(id);
  return true;
}

export const defaultProcessFactory: IAgentProcessFactory = {
  create(opts: AgentProcessOptions): IAgentProcess {
    // An unregistered id falls back to Claude; a provider funny removed must not.
    const retired = opts.provider ? retiredProviderProblem(opts.provider) : null;
    if (retired) throw new Error(retired);
    const Ctor = providerRegistry.get(opts.provider ?? 'claude') ?? SDKClaudeProcess;
    return new Ctor(opts);
  },
};
