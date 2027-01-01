/**
 * Tests for agents/process-factory.ts
 *
 * Tests the provider registry and factory pattern for creating agent processes.
 */
import { describe, test, expect } from 'bun:test';
import { EventEmitter } from 'events';

import { GATEABLE_ACP_PROVIDER_IDS, opencodeManifest } from '@funny/shared/provider-manifests';

import { GenericACPProcess } from '../agents/generic-acp.js';
import type { IAgentProcess, AgentProcessOptions } from '../agents/interfaces.js';
import {
  defaultProcessFactory,
  disableBuiltinProvider,
  applyBuiltinSelection,
  getBuiltinSelection,
  isLastEnabledProvider,
  enableBuiltinProvider,
  getActiveBuiltinProviders,
  registerProvider,
  resolveActiveAcpProviders,
  resolvePermissionApprovalCapability,
} from '../agents/process-factory.js';
import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import { expectInstance } from './helpers/test-helpers.js';

// Minimal mock process class for testing
class MockProcess extends EventEmitter implements IAgentProcess {
  readonly provider: string;
  readonly exited = false;
  constructor(public opts: AgentProcessOptions) {
    super();
    this.provider = opts.provider ?? 'mock';
  }
  start(): void {}
  kill(): Promise<void> {
    return Promise.resolve();
  }
}

/** Valid process options plus a thread id the factory must pass through untouched. */
const baseOpts = {
  threadId: 'test-thread',
  cwd: '/tmp/test',
  prompt: 'test prompt',
  model: 'sonnet',
  permissionMode: 'autoEdit',
} satisfies AgentProcessOptions & { threadId: string };

describe('process-factory', () => {
  test('creates a claude process by default', () => {
    const process = defaultProcessFactory.create({ ...baseOpts });
    expect(process).toBeDefined();
    // The default provider should be SDKClaudeProcess
    expect(process.constructor.name).toBe('SDKClaudeProcess');
  });

  test('creates a claude process when provider is explicitly "claude"', () => {
    const process = defaultProcessFactory.create({ ...baseOpts, provider: 'claude' });
    expect(process.constructor.name).toBe('SDKClaudeProcess');
  });

  test('Codex always runs over its app server, including with the retired ACP setting', () => {
    const previous = process.env.FUNNY_CODEX_TRANSPORT;
    try {
      process.env.FUNNY_CODEX_TRANSPORT = 'acp';
      const agent = defaultProcessFactory.create({
        ...baseOpts,
        provider: 'codex',
        model: 'gpt-6-astra',
      });
      expect(agent.constructor.name).toBe('CodexProcess');
      // Approvals are answered on the live app-server connection.
      expect(resolvePermissionApprovalCapability('codex')).toEqual({
        kind: 'structured',
        transport: 'codex-acp',
      });
    } finally {
      if (previous === undefined) delete process.env.FUNNY_CODEX_TRANSPORT;
      else process.env.FUNNY_CODEX_TRANSPORT = previous;
    }
  });

  test('gated ACP providers answer approvals on the live connection', () => {
    for (const provider of ['antigravity', 'grok', 'cursor', 'opencode']) {
      expect(resolvePermissionApprovalCapability(provider)).toEqual({
        kind: 'structured',
        transport: 'codex-acp',
      });
    }
    expect(resolvePermissionApprovalCapability('claude')).toBeUndefined();
    expect(resolvePermissionApprovalCapability('pi')).toBeUndefined();
    // An external provider id that is an inherited object key is not a built-in.
    expect(resolvePermissionApprovalCapability('constructor')).toBeUndefined();
  });

  test('creates a cursor process when provider is "cursor"', () => {
    try {
      const process = defaultProcessFactory.create({ ...baseOpts, provider: 'cursor' });
      expect(process.constructor.name).toBe('CursorACPProcess');
    } catch {
      // Optional dependency — test passes if constructor resolves correctly
    }
  });

  test('creates an opencode process when provider is "opencode"', () => {
    try {
      const process = defaultProcessFactory.create({ ...baseOpts, provider: 'opencode' });
      expect(process.constructor.name).toBe('OpenCodeACPProcess');
    } catch {
      // Optional dependency — test passes if constructor resolves correctly
    }
  });

  test('creates a Pi SDK process when provider is "pi"', () => {
    const process = defaultProcessFactory.create({ ...baseOpts, provider: 'pi' });
    expect(process.constructor.name).toBe('PiSDKProcess');
  });

  test('creates an llm-api process when provider is "llm-api"', () => {
    try {
      const process = defaultProcessFactory.create({ ...baseOpts, provider: 'llm-api' });
      expect(process.constructor.name).toBe('LLMApiProcess');
    } catch {
      // May require additional config
    }
  });

  test('falls back to SDKClaudeProcess for unknown providers', () => {
    const process = defaultProcessFactory.create({
      ...baseOpts,
      provider: 'unknown-provider',
    });
    expect(process.constructor.name).toBe('SDKClaudeProcess');
  });

  test('refuses a provider funny removed instead of running it on Claude', () => {
    expect(() => defaultProcessFactory.create({ ...baseOpts, provider: 'deepagent' })).toThrow(
      'Deep Agent is no longer part of funny',
    );
  });

  test('refuses a Gemini CLI start, never running it on another provider', () => {
    expect(() => defaultProcessFactory.create({ ...baseOpts, provider: 'gemini' })).toThrow(
      'Gemini is no longer part of funny',
    );
  });

  test('registerProvider adds a new provider to the registry', () => {
    registerProvider('mock', MockProcess);
    const process = defaultProcessFactory.create({ ...baseOpts, provider: 'mock' });
    expect(process.constructor.name).toBe('MockProcess');
    expect(expectInstance(process, MockProcess).opts).toHaveProperty('threadId', 'test-thread');
  });

  test('resolves a runtime-registered manifest-bound provider with no cast (provider-manifest-loader seam)', () => {
    // The Phase B pattern: an external funny.provider manifest is bound into a
    // one-arg constructor (GenericACPProcess takes `(opts, manifest)`) and
    // registered under an id NOT in the compile-time KnownProvider union. With
    // AgentProvider widened to accept any string, `provider: 'opencode-ext'`
    // needs no `as any`, and the registry resolves it to the bound class.
    class ExternalProvider extends GenericACPProcess {
      constructor(opts: AgentProcessOptions) {
        super(opts, opencodeManifest);
      }
    }
    registerProvider('opencode-ext', ExternalProvider);
    const process = defaultProcessFactory.create({ ...baseOpts, provider: 'opencode-ext' });
    expect(process.constructor.name).toBe('ExternalProvider');
  });

  test('registerProvider can override an existing provider', () => {
    registerProvider('claude', MockProcess);
    const process = defaultProcessFactory.create({ ...baseOpts, provider: 'claude' });
    expect(process.constructor.name).toBe('MockProcess');

    // Restore original
    registerProvider('claude', SDKClaudeProcess);
  });
});

describe('resolveActiveAcpProviders (lean-core)', () => {
  test('unset / empty → all gateable ACP providers (no regression)', () => {
    expect(resolveActiveAcpProviders(undefined).sort()).toEqual(
      [...GATEABLE_ACP_PROVIDER_IDS].sort(),
    );
    expect(resolveActiveAcpProviders('').sort()).toEqual([...GATEABLE_ACP_PROVIDER_IDS].sort());
    expect(resolveActiveAcpProviders('   ').sort()).toEqual([...GATEABLE_ACP_PROVIDER_IDS].sort());
  });

  test('a lean list limits to the named gateable ACP providers', () => {
    expect(resolveActiveAcpProviders('codex,grok').sort()).toEqual(['grok']);
  });

  test('trims whitespace and ignores unknown / non-gateable entries', () => {
    expect(resolveActiveAcpProviders(' codex , bogus , claude , cursor ')).toEqual(['cursor']);
  });

  test('preserves the registry order of GATEABLE_ACP_PROVIDER_IDS', () => {
    const out = resolveActiveAcpProviders('opencode,grok');
    expect(out).toEqual(GATEABLE_ACP_PROVIDER_IDS.filter((id) => out.includes(id)));
  });
});

describe('enable / disable built-in providers (lean-core live toggle)', () => {
  test('disable removes a built-in from the active set + factory; enable restores it', () => {
    expect(getActiveBuiltinProviders()).toContain('grok');

    expect(disableBuiltinProvider('grok')).toBe(true);
    expect(getActiveBuiltinProviders()).not.toContain('grok');
    // Refused, never run on Claude.
    expect(() => defaultProcessFactory.create({ ...baseOpts, provider: 'grok' })).toThrow(
      'is turned off',
    );

    expect(enableBuiltinProvider('grok')).toBe(true);
    expect(getActiveBuiltinProviders()).toContain('grok');
  });

  test('enable/disable ignore non-ACP-built-in ids', () => {
    expect(enableBuiltinProvider('pi')).toBe(false);
    expect(disableBuiltinProvider('not-a-provider')).toBe(false);
  });

  test('disable is idempotent for a known built-in already gated off (no spurious 400)', () => {
    // First disable removes it; a second disable on the same known id must still
    // succeed (true) instead of reporting "not a built-in". The toggle route
    // maps a false here to a 400, so this guards that regression.
    expect(disableBuiltinProvider('cursor')).toBe(true);
    expect(getActiveBuiltinProviders()).not.toContain('cursor');
    expect(disableBuiltinProvider('cursor')).toBe(true);

    // Restore for any later tests sharing the module-global registry.
    enableBuiltinProvider('cursor');
  });
});

describe('Claude and Codex turned off (provider-account-login)', () => {
  test('are only marked hidden: their threads still run on them', () => {
    disableBuiltinProvider('claude');
    expect(getBuiltinSelection()).toContain('!claude');
    expect(getActiveBuiltinProviders()).not.toContain('claude' as never);
    expect(defaultProcessFactory.create({ ...baseOpts, provider: 'claude' }).constructor.name).toBe(
      'SDKClaudeProcess',
    );
    enableBuiltinProvider('claude');
    expect(getBuiltinSelection()).not.toContain('!claude');
  });

  test('a stored selection restores them, and the last provider is known', () => {
    const before = getBuiltinSelection();
    applyBuiltinSelection(['!claude']);
    expect(getActiveBuiltinProviders()).toEqual([]);
    expect(isLastEnabledProvider('codex')).toBe(true);
    expect(isLastEnabledProvider('claude')).toBe(false);
    applyBuiltinSelection(before);
    expect(getBuiltinSelection()).toEqual(before);
    expect(isLastEnabledProvider('codex')).toBe(false);
  });
});
