import { describe, expect, test } from 'bun:test';

import { toolComponent } from '@/components/workbench/tool-components';
import {
  TOOLS,
  TOOL_GROUPS,
  type ToolPanelContext,
  availableTools,
  findTool,
  toolForReviewTab,
  toolForUrlParam,
} from '@/lib/tool-panels/registry';
import en from '@/locales/en/translation.json';

const ctx = (patch: Partial<ToolPanelContext> = {}): ToolPanelContext => ({
  hasThread: true,
  projectId: 'p1',
  scratch: false,
  canShowGit: true,
  canShowComments: true,
  board: false,
  ...patch,
});

function translation(key: string): unknown {
  // SAFETY: walking a parsed JSON object by its own keys.
  return key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], en);
}

describe('tool catalog', () => {
  test('ids are unique', () => {
    const ids = TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('Alt keys are unique and leave Alt+H to share', () => {
    const keys = TOOLS.flatMap((t) => (t.altKey ? [t.altKey] : []));
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('h');
  });

  test('URL params are unique across tools, and the first one is the id', () => {
    const params = TOOLS.flatMap((t) => t.urlParams);
    expect(new Set(params).size).toBe(params.length);
    for (const tool of TOOLS) expect(tool.urlParams[0]).toBe(tool.id);
  });

  test('every title key resolves to an English string', () => {
    for (const tool of TOOLS) expect(typeof translation(tool.titleKey)).toBe('string');
    for (const group of TOOL_GROUPS) {
      expect(typeof translation(`workbench.groups.${group}`)).toBe('string');
    }
  });

  test("only the terminal is multi-instance (the browser is the thread's one)", () => {
    const multi = TOOLS.filter((t) => t.instances === 'multi').map((t) => t.id);
    expect(multi).toEqual(['terminal']);
  });

  test('the legacy panel values open their first tool', () => {
    expect(toolForUrlParam('review')?.id).toBe('changes');
    expect(toolForUrlParam('github')?.id).toBe('prs');
    expect(toolForUrlParam('nope')).toBeUndefined();
  });

  test('every legacy review sub-tab maps to one tool', () => {
    for (const tab of ['changes', 'graph', 'stash', 'worktrees', 'prs', 'ci', 'issues']) {
      expect(toolForReviewTab(tab)).toBeDefined();
    }
    expect(toolForReviewTab('graph')?.id).toBe('history');
    expect(toolForReviewTab('ci')?.id).toBe('actions');
  });

  test('a scratch thread offers no git, github or project tool', () => {
    const ids = availableTools(ctx({ scratch: true, projectId: null, canShowGit: false })).map(
      (t) => t.id,
    );
    for (const id of ['changes', 'prs', 'files', 'terminal', 'tests']) {
      expect(ids).not.toContain(id);
    }
    expect(ids).toContain('activity');
  });

  test('every right-area tool has a component; the test runner and the terminal have none', () => {
    for (const tool of TOOLS) {
      if (tool.defaultArea === 'right') expect(toolComponent(tool.id)).not.toBeNull();
      else expect(toolComponent(tool.id)).toBeNull();
    }
  });

  test('only the test runner opens in the center, only the terminal at the bottom', () => {
    expect(TOOLS.filter((t) => t.defaultArea === 'center').map((t) => t.id)).toEqual(['tests']);
    expect(TOOLS.filter((t) => t.defaultArea === 'bottom').map((t) => t.id)).toEqual(['terminal']);
    expect(findTool('lanes')?.viewWide).toBe(true);
  });
});
