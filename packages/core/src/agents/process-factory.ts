/**
 * Default multi-provider process factory.
 *
 * Uses a registry map to route to the correct process class based on `opts.provider`.
 * Reusable by both the server (AgentRunner) and the pipeline service.
 *
 * To add a provider: its descriptor (`@funny/shared/provider-descriptors`), then a class
 * implementing IAgentProcess in one of the two tables below, which do not compile without it.
 * One loaded at runtime calls `registerProvider('name', MyProcess)` instead.
 */

import type { AgentProvider, PermissionApprovalCapability } from '@funny/shared';
import { retiredProviderProblem } from '@funny/shared/models';
import { disabledProviderMarker } from '@funny/shared/provider-account';
import type { ProviderId } from '@funny/shared/provider-descriptors';
import {
  ACP_MANIFESTS,
  GATEABLE_ACP_PROVIDER_IDS,
  type GateableAcpProvider,
} from '@funny/shared/provider-manifests';

import { AntigravityACPProcess } from './antigravity-acp.js';
import { CodexProcess } from './codex-process.js';
import { CursorACPProcess } from './cursor-acp.js';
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
const ALWAYS_ON_PROCESSES: Record<
  Exclude<ProviderId, GateableAcpProvider> | 'llm-api',
  ProcessConstructor
> = {
  claude: SDKClaudeProcess,
  codex: CodexProcess,
  'llm-api': LLMApiProcess,
  pi: PiSDKProcess,
};

// The gateable ACP built-ins, keyed by id.
const ACP_BUILTIN_PROCESSES: Record<GateableAcpProvider, ProcessConstructor> = {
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
  const registry = new Map<string, ProcessConstructor>(Object.entries(ALWAYS_ON_PROCESSES));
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

// Claude and Codex are never unregistered: turned off, they are only left out of
// the pickers, and their threads go on running on them.
const HIDEABLE_PROVIDERS = ['claude', 'codex'] as const;
const hiddenProviders = new Set<string>();

function isHideable(id: string): boolean {
  return HIDEABLE_PROVIDERS.some((provider) => provider === id);
}

/**
 * What the user has turned on, as advertised and stored: the active ACP
 * built-ins, and a marker for each of Claude and Codex turned off.
 */
export function getBuiltinSelection(): string[] {
  return [...getActiveBuiltinProviders(), ...[...hiddenProviders].map(disabledProviderMarker)];
}

/** Restore a stored selection (`getBuiltinSelection`). */
export function applyBuiltinSelection(selection: readonly string[]): void {
  const want = new Set(selection);
  for (const id of GATEABLE_ACP_PROVIDER_IDS) {
    if (want.has(id)) enableBuiltinProvider(id);
    else disableBuiltinProvider(id);
  }
  for (const id of HIDEABLE_PROVIDERS) {
    if (want.has(disabledProviderMarker(id))) hiddenProviders.add(id);
    else hiddenProviders.delete(id);
  }
}

/** Whether turning `id` off would leave no Claude, Codex or ACP built-in on. */
export function isLastEnabledProvider(id: string): boolean {
  const enabled = [
    ...HIDEABLE_PROVIDERS.filter((provider) => !hiddenProviders.has(provider)),
    ...getActiveBuiltinProviders(),
  ];
  return enabled.length === 1 && enabled[0] === id;
}

/** Enable a built-in provider live (no restart). False if `id` cannot be toggled. */
export function enableBuiltinProvider(id: string): boolean {
  if (isHideable(id)) {
    hiddenProviders.delete(id);
    return true;
  }
  if (!isAcpCliProvider(id)) return false;
  registerProvider(id, ACP_BUILTIN_PROCESSES[id]);
  return true;
}

/** Disable a built-in provider live (no restart). Idempotent: returns
 *  false ONLY when `id` cannot be toggled — disabling one that is
 *  already gated off still returns true (the caller's intent is satisfied).
 *  Returning `unregisterProvider`'s "was it present" result here would surface
 *  a spurious 400 in the toggle route when the registry is already in the
 *  requested state (e.g. after a restart restored a lean set). */
export function disableBuiltinProvider(id: string): boolean {
  if (isHideable(id)) {
    hiddenProviders.add(id);
    return true;
  }
  if (!isAcpCliProvider(id)) return false;
  unregisterProvider(id);
  return true;
}

/**
 * Why a thread of an ACP built-in the user turned off cannot start, or null. Its
 * id is no longer registered, and an unregistered id falls back to Claude.
 */
export function disabledProviderProblem(provider: string): string | null {
  if (!isAcpCliProvider(provider) || providerRegistry.has(provider)) return null;
  return `${ACP_MANIFESTS[provider].label} is turned off. Turn it on in Settings > Providers, or choose another model.`;
}

export const defaultProcessFactory: IAgentProcessFactory = {
  create(opts: AgentProcessOptions): IAgentProcess {
    // An unregistered id falls back to Claude; a provider funny removed, or the
    // user turned off, must not.
    const refused = opts.provider
      ? (retiredProviderProblem(opts.provider) ?? disabledProviderProblem(opts.provider))
      : null;
    if (refused) throw new Error(refused);
    const Ctor = providerRegistry.get(opts.provider ?? 'claude') ?? SDKClaudeProcess;
    return new Ctor(opts);
  },
};
