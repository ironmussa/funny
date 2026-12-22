import { describe, expect, test } from 'bun:test';

import {
  AUTOMATION_DISALLOWED_TOOLS,
  AUTOMATION_PROVIDERS,
  automationRunsReadOnly,
  KNOWN_PROVIDER_IDS,
} from '../models.js';
import {
  deniedToolsProviderProblem,
  ORCHESTRATOR_REFUSAL,
  STANDARD_TOOLS,
  orchestratorOffersFunnyTool,
  parseStoredToolPolicy,
  storedToolPolicyId,
  storedToolPolicySchema,
  toolListsOfPermissions,
  toolPolicyDenial,
  toolPolicyProviderProblem,
} from '../tool-policy.js';

describe('stored tool policy', () => {
  test('parses a valid value', () => {
    const value = {
      id: 'default' as const,
      allowedTools: ['Read'],
      disallowedTools: ['WebSearch'],
    };
    expect(storedToolPolicySchema.parse(value)).toEqual(value);
    expect(parseStoredToolPolicy(JSON.stringify(value))).toEqual(value);
    expect(storedToolPolicyId(JSON.stringify(value))).toBe('default');
  });

  test('refuses an unknown id', () => {
    const value: unknown = { id: 'admin', allowedTools: [], disallowedTools: [] };
    expect(storedToolPolicySchema.safeParse(value).success).toBe(false);
    expect(parseStoredToolPolicy(JSON.stringify(value))).toBeNull();
  });

  test('reads a thread from before the change, or an unreadable column, as Default', () => {
    expect(parseStoredToolPolicy(null)).toBeNull();
    expect(parseStoredToolPolicy('{not json')).toBeNull();
    expect(storedToolPolicyId(null)).toBe('default');
    expect(
      storedToolPolicyId(
        JSON.stringify({ id: 'orchestrator', allowedTools: [], disallowedTools: [] }),
      ),
    ).toBe('orchestrator');
  });
});

describe('per-tool permissions as lists', () => {
  test('a user who never saved permissions allows every standard tool', () => {
    expect(toolListsOfPermissions(null)).toEqual({
      allowedTools: [...STANDARD_TOOLS],
      disallowedTools: [],
    });
  });

  test('"ask" is in neither list', () => {
    expect(toolListsOfPermissions({ Read: 'allow', Bash: 'ask', WebSearch: 'deny' })).toEqual({
      allowedTools: ['Read'],
      disallowedTools: ['WebSearch'],
    });
  });
});

describe('the Orchestrator policy', () => {
  test.each([
    'Read',
    'Glob',
    'Grep',
    'WebSearch',
    'WebFetch',
    'AskUserQuestion',
    'TodoWrite',
    'ToolSearch',
    'Skill',
    'Agent',
    'Task',
    'ExitPlanMode',
    'mcp__funny__funny_spawn_thread',
    'mcp__funny__funny_read_thread',
    'mcp__funny__funny_watch',
    'mcp__funny__funny_factory_runs',
    'mcp__funny__funny_issue_list',
    'mcp__funny__funny_issue_read',
    'mcp__funny__funny_issue_create',
    'mcp__funny__funny_issue_comment',
    'mcp__funny__funny_issue_update',
  ])('lets %s through', (tool) => {
    expect(toolPolicyDenial('orchestrator', tool)).toBeNull();
  });

  test.each([
    'Bash',
    'Edit',
    'Write',
    'NotebookEdit',
    'MultiEdit',
    'mcp__other__do_thing',
    'mcp__funny_browser__browser_open',
    'mcp__funny_desktop__desktop_act',
    'mcp__funny__funny_run_command',
    'mcp__funny__funny_run_checks',
    'mcp__funny__funny_move_to_worktree',
    'mcp__funny__funny_request_secret',
    'mcp__funny__funny_automation_create',
    'SomeToolTheSdkAddsTomorrow',
  ])('refuses %s and says where the work goes', (tool) => {
    expect(toolPolicyDenial('orchestrator', tool)).toBe(ORCHESTRATOR_REFUSAL);
  });

  test('the refusal names funny_spawn_thread', () => {
    expect(ORCHESTRATOR_REFUSAL).toContain('only orchestrates');
    expect(ORCHESTRATOR_REFUSAL).toContain('funny_spawn_thread');
  });

  test('offers the thread, watcher, issue and factory tools of funny, and no other', () => {
    expect(orchestratorOffersFunnyTool('funny_spawn_thread')).toBe(true);
    expect(orchestratorOffersFunnyTool('funny_factory_control')).toBe(true);
    // It runs no command: the issue tools are how it opens and keeps issues.
    expect(orchestratorOffersFunnyTool('funny_issue_create')).toBe(true);
    expect(orchestratorOffersFunnyTool('funny_run_command')).toBe(false);
    expect(orchestratorOffersFunnyTool('funny_request_secret')).toBe(false);
    // Names only: it names in a brief the secrets a task needs, and asks for none.
    expect(orchestratorOffersFunnyTool('funny_list_secrets')).toBe(true);
  });
});

describe('the Default policy', () => {
  test('refuses nothing', () => {
    for (const tool of ['Bash', 'Edit', 'mcp__other__do_thing', 'Anything']) {
      expect(toolPolicyDenial('default', tool)).toBeNull();
      expect(toolPolicyDenial(null, tool)).toBeNull();
    }
  });
});

describe('providers', () => {
  test('a restricting policy needs a provider funny can hold to it', () => {
    expect(toolPolicyProviderProblem('orchestrator', 'claude')).toBeNull();
    expect(toolPolicyProviderProblem('orchestrator', 'codex')).toContain('needs Claude');
    expect(toolPolicyProviderProblem('default', 'codex')).toBeNull();
    expect(toolPolicyProviderProblem('default', 'antigravity')).toBeNull();
  });
});

describe('deniedToolsProviderProblem', () => {
  const AUTOMATION = [...AUTOMATION_DISALLOWED_TOOLS];

  // Every provider: a start that denies Bash either has the denial applied or fails.
  test.each([...KNOWN_PROVIDER_IDS])('%s: a denied Bash is applied or refuses the start', (id) => {
    const problem = deniedToolsProviderProblem(id, ['Bash'], false);
    if (id === 'claude' || id === 'pi') expect(problem).toBeNull();
    else expect(problem).toContain('denies Bash');
  });

  test('a start that denies nothing runs on every provider', () => {
    for (const id of KNOWN_PROVIDER_IDS) {
      expect(deniedToolsProviderProblem(id, [], false)).toBeNull();
    }
  });

  test('Codex holds a denied question tool, and the write tools only when read-only', () => {
    expect(deniedToolsProviderProblem('codex', ['AskUserQuestion'], false)).toBeNull();
    expect(deniedToolsProviderProblem('codex', AUTOMATION, false)).not.toBeNull();
    expect(deniedToolsProviderProblem('codex', AUTOMATION, true)).toBeNull();
    // Its own web search is not part of the read-only profile.
    expect(deniedToolsProviderProblem('codex', ['WebSearch'], true)).toContain('WebSearch');
  });

  test('every automation provider holds the automation list', () => {
    for (const id of AUTOMATION_PROVIDERS) {
      expect(deniedToolsProviderProblem(id, AUTOMATION, automationRunsReadOnly(id))).toBeNull();
    }
  });
});
