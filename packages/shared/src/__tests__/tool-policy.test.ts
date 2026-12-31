import { describe, expect, test } from 'bun:test';

import {
  AUTOMATION_DISALLOWED_TOOLS,
  AUTOMATION_PROVIDERS,
  automationRunsReadOnly,
  KNOWN_PROVIDER_IDS,
} from '../models.js';
import {
  commandToolDenial,
  deniedToolsProviderProblem,
  deniesShell,
  FUNNY_COMMAND_TOOLS,
  limitedToolPolicy,
  shellCommandOfTool,
  withToolOverride,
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

  test('the standard tools are the ones Preferences lists', () => {
    expect([...STANDARD_TOOLS].sort()).toEqual([
      'Bash',
      'Edit',
      'Glob',
      'Grep',
      'NotebookEdit',
      'Read',
      'Task',
      'TodoWrite',
      'WebFetch',
      'WebSearch',
      'Write',
    ]);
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
    'TaskCreate',
    'TaskGet',
    'TaskList',
    'TaskUpdate',
    'EnterPlanMode',
    'ToolSearch',
    'Skill',
    'Agent',
    'Task',
    'ExitPlanMode',
    'mcp__funny__funny_spawn_thread',
    'mcp__funny__funny_read_thread',
    'mcp__funny__funny_thread_changes',
    'mcp__funny__funny_search_threads',
    'mcp__funny__funny_send_to_thread',
    'mcp__funny__funny_thread_set_stage',
    'mcp__funny__funny_remove_queued_message',
    'mcp__funny__funny_settings_get',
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
    'mcp__funny__funny_delete_secret',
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

  test.each(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'WebFetch', 'ExitPlanMode'])(
    'Codex holds a denied %s on a read-only thread only',
    (tool) => {
      expect(deniedToolsProviderProblem('codex', [tool], true)).toBeNull();
      expect(deniedToolsProviderProblem('codex', [tool], false)).toContain(`denies ${tool}`);
    },
  );

  test('every automation provider holds the automation list', () => {
    for (const id of AUTOMATION_PROVIDERS) {
      expect(deniedToolsProviderProblem(id, AUTOMATION, automationRunsReadOnly(id))).toBeNull();
    }
  });
});

describe('a policy limited by its creator', () => {
  const base = {
    id: 'default' as const,
    allowedTools: ['Read', 'Bash'],
    disallowedTools: ['Task'],
  };

  test('the denied list adds to the policy, and wins over what it allows', () => {
    expect(limitedToolPolicy(base, { disallowedTools: ['Bash', 'Task'] })).toEqual({
      id: 'default',
      allowedTools: ['Read'],
      disallowedTools: ['Task', 'Bash'],
      limitedBy: 'automation',
    });
  });

  test('the allowed list replaces the policy, and never opens what it denies', () => {
    expect(limitedToolPolicy(base, { allowedTools: ['Grep', 'Task'] })).toEqual({
      id: 'default',
      allowedTools: ['Grep'],
      disallowedTools: ['Task'],
      limitedBy: 'automation',
    });
  });

  test('is still limited when it is read back', () => {
    const limited = limitedToolPolicy(base, {});
    expect(parseStoredToolPolicy(JSON.stringify(limited))).toEqual(limited);
  });
});

describe('the lists a creator on the server sets for one start', () => {
  test('move to toolOverride, and leave the fields a browser could fill', () => {
    const body = { prompt: 'x', allowedTools: ['Read'], disallowedTools: ['Bash'] };
    expect(JSON.parse(JSON.stringify(withToolOverride(body)))).toEqual({
      prompt: 'x',
      toolOverride: { allowedTools: ['Read'], disallowedTools: ['Bash'] },
    });
    expect(withToolOverride({ disallowedTools: ['Bash'] })).toMatchObject({
      toolOverride: { disallowedTools: ['Bash'] },
    });
    // An empty list is a list: it allows nothing.
    expect(withToolOverride({ allowedTools: [] })).toMatchObject({
      toolOverride: { allowedTools: [] },
    });
  });

  test('a body without lists, or with something else in them, is left as it is', () => {
    const plain = { prompt: 'x' };
    expect(withToolOverride(plain)).toBe(plain);
    const invalid = { allowedTools: 'Read' };
    expect(withToolOverride(invalid)).toBe(invalid);
  });
});

describe('the tools that run a command', () => {
  const NAMES = [
    'funny_run_command',
    'funny_stop_command',
    'funny_run_checks',
    'funny_move_to_worktree',
  ];

  test('are refused with Bash denied, and only then', () => {
    expect([...FUNNY_COMMAND_TOOLS]).toEqual(NAMES);
    for (const name of NAMES) {
      expect(commandToolDenial(`mcp__funny__${name}`, ['Bash'])).toContain('Bash is denied');
      expect(commandToolDenial(`mcp__funny__${name}`, ['Edit'])).toBeNull();
      expect(commandToolDenial(`mcp__funny__${name}`, undefined)).toBeNull();
      expect(commandToolDenial(`mcp__other__${name}`, ['Bash'])).toBeNull();
    }
    expect(commandToolDenial('mcp__funny__funny_read_thread', ['Bash'])).toBeNull();
  });

  test('a start has no shell in ask mode or with Bash denied', () => {
    expect(deniesShell(undefined, 'ask')).toBe(true);
    expect(deniesShell(['Bash'], 'autoEdit')).toBe(true);
    expect(deniesShell(['Edit'], 'autoEdit')).toBe(false);
    expect(deniesShell(undefined)).toBe(false);
  });

  test('are asked about as the command they would run', () => {
    const run = 'mcp__funny__funny_run_command';
    const checks = 'mcp__funny__funny_run_checks';
    expect(shellCommandOfTool(run, { command: 'rm x' })).toBe('rm x');
    expect(shellCommandOfTool(checks, { kind: 'test', command: 'rm x' })).toBe('rm x');
    expect(shellCommandOfTool(checks, { kind: 'test', scope: ['a', 'b'], filter: 'c' })).toBe(
      'funny_run_checks test a b c',
    );
    expect(shellCommandOfTool(checks, { kind: 'lint' })).toBe('funny_run_checks lint');
    expect(shellCommandOfTool('Bash', { command: 'rm x' })).toBeNull();
    expect(shellCommandOfTool('mcp__funny__funny_stop_command', {})).toBeNull();
  });

  test('a call whose command cannot be read is an empty command, which no saved rule covers', () => {
    const run = 'mcp__funny__funny_run_command';
    for (const input of [undefined, null, {}, { command: 7 }]) {
      expect(shellCommandOfTool(run, input)).toBe('');
    }
  });
});

test('a refusal without a provider still says why', () => {
  expect(toolPolicyProviderProblem('orchestrator', null)).toContain('cannot hold this provider');
  expect(deniedToolsProviderProblem(null, ['Bash', 'Edit'], true)).toContain(
    'denies Bash, Edit, and funny cannot hold this provider',
  );
  // Only Codex holds tools of its own.
  expect(deniedToolsProviderProblem('gemini', ['AskUserQuestion'], true)).toContain(
    'cannot hold gemini',
  );
});
