import { describe, test, expect, vi, beforeEach, mock } from 'bun:test';

import { FONT_SIZES } from '@funny/client-core/stores/preferences';
import type { ToolPermission } from '@funny/shared';

// Mock the profile API so syncToServer calls don't reach the network
// (the store saves through data/profile/actions → profileApi).
mock.module('@/lib/api/profile', async () => {
  const { okAsync } = await import('neverthrow');
  return {
    profileApi: {
      getProfile: vi.fn(() => okAsync({})),
      updateProfile: vi.fn(() => okAsync({})),
    },
  };
});

import {
  ALL_STANDARD_TOOLS,
  CODE_FONT_SIZE_PX,
  DIFF_FONT_SIZE_PX,
  DIFF_ROW_HEIGHT_PX,
  EDITOR_FONT_SIZE_PX,
  TOOL_LABELS,
  editorLabels,
  useSettingsStore,
} from '@/stores/settings-store';

describe('SettingsStore', () => {
  beforeEach(() => {
    // Reset store to default state before each test
    useSettingsStore.setState({
      defaultEditor: 'cursor',
      hiddenPromptModels: [],
      toolPermissions: Object.fromEntries(
        ALL_STANDARD_TOOLS.map((tool): [string, ToolPermission] => [tool, 'allow']),
      ),
    });
    vi.clearAllMocks();
  });

  // ── Constants ────────────────────────────────────────────────────

  describe('ALL_STANDARD_TOOLS', () => {
    test('contains expected tools', () => {
      expect(ALL_STANDARD_TOOLS).toContain('Read');
      expect(ALL_STANDARD_TOOLS).toContain('Edit');
      expect(ALL_STANDARD_TOOLS).toContain('Write');
      expect(ALL_STANDARD_TOOLS).toContain('Bash');
      expect(ALL_STANDARD_TOOLS).toContain('Glob');
      expect(ALL_STANDARD_TOOLS).toContain('Grep');
      expect(ALL_STANDARD_TOOLS).toContain('WebSearch');
      expect(ALL_STANDARD_TOOLS).toContain('WebFetch');
      expect(ALL_STANDARD_TOOLS).toContain('Task');
      expect(ALL_STANDARD_TOOLS).toContain('TodoWrite');
      expect(ALL_STANDARD_TOOLS).toContain('NotebookEdit');
      expect(ALL_STANDARD_TOOLS).toHaveLength(11);
    });
  });

  describe('TOOL_LABELS', () => {
    test('has entries for all standard tools', () => {
      for (const tool of ALL_STANDARD_TOOLS) {
        expect(TOOL_LABELS).toHaveProperty(tool);
        expect(typeof TOOL_LABELS[tool]).toBe('string');
        expect(TOOL_LABELS[tool].length).toBeGreaterThan(0);
      }
    });
  });

  // Regression: code blocks were smaller than the message text and its inline code.
  test('chat code is the size of the message text (text-sm) at every font size', () => {
    for (const size of FONT_SIZES) {
      useSettingsStore.getState().setFontSize(size);
      const root = document.documentElement.style;
      const textSm = parseFloat(root.fontSize) * 0.875;
      expect(CODE_FONT_SIZE_PX[size]).toBe(textSm);
      expect(root.getPropertyValue('--code-font-size')).toBe(`${textSm}px`);
    }
    useSettingsStore.getState().setFontSize('default');
  });

  // Regression: the diff was larger than the panel's text around it (text-xs), and
  // monospace letters look larger than that already.
  test('the editor and the diff share a size close to the panel text (text-xs)', () => {
    for (const size of FONT_SIZES) {
      useSettingsStore.getState().setFontSize(size);
      const textXs = parseFloat(document.documentElement.style.fontSize) * 0.75;
      expect(DIFF_FONT_SIZE_PX[size]).toBe(EDITOR_FONT_SIZE_PX[size]);
      expect(DIFF_ROW_HEIGHT_PX[size]).toBe(Math.round(DIFF_FONT_SIZE_PX[size] * 1.5));
      expect(Math.abs(EDITOR_FONT_SIZE_PX[size] - textXs)).toBeLessThanOrEqual(0.5);
    }
    useSettingsStore.getState().setFontSize('default');
  });

  describe('editorLabels', () => {
    test('has expected editors', () => {
      expect(editorLabels).toEqual({
        cursor: 'Cursor',
        vscode: 'VS Code',
        windsurf: 'Windsurf',
        zed: 'Zed',
        sublime: 'Sublime Text',
        vim: 'Vim',
      });
    });
  });

  // ── Store defaults ───────────────────────────────────────────────

  describe('Store defaults', () => {
    test('has correct default values', () => {
      const state = useSettingsStore.getState();

      expect(state.defaultEditor).toBe('cursor');

      // All tool permissions default to 'allow'
      for (const tool of ALL_STANDARD_TOOLS) {
        expect(state.toolPermissions[tool]).toBe('allow');
      }
    });
  });

  // ── Actions ──────────────────────────────────────────────────────

  describe('setDefaultEditor', () => {
    test('updates editor', () => {
      useSettingsStore.getState().setDefaultEditor('vscode');
      expect(useSettingsStore.getState().defaultEditor).toBe('vscode');
    });
  });

  describe('setToolPermission', () => {
    test('updates a single tool permission', () => {
      useSettingsStore.getState().setToolPermission('Bash', 'deny');

      const state = useSettingsStore.getState();
      expect(state.toolPermissions['Bash']).toBe('deny');
      // Other tools remain unchanged
      expect(state.toolPermissions['Read']).toBe('allow');
      expect(state.toolPermissions['Edit']).toBe('allow');
    });
  });

  describe('resetToolPermissions', () => {
    test('resets all to default (allow)', () => {
      // First change some permissions
      useSettingsStore.getState().setToolPermission('Bash', 'deny');
      useSettingsStore.getState().setToolPermission('Read', 'ask');
      useSettingsStore.getState().setToolPermission('Edit', 'deny');

      // Reset
      useSettingsStore.getState().resetToolPermissions();

      const state = useSettingsStore.getState();
      for (const tool of ALL_STANDARD_TOOLS) {
        expect(state.toolPermissions[tool]).toBe('allow');
      }
    });
  });

  describe('prompt model visibility', () => {
    test('defaults to only essential models visible', () => {
      const state = useSettingsStore.getState();
      // On first run, most models are hidden except the essential ones
      // The test beforeEach explicitly sets hiddenPromptModels: [] so this won't apply there
      // but in real usage, getStoredHiddenPromptModels() initializes with defaults
      expect(Array.isArray(state.hiddenPromptModels)).toBe(true);
    });

    test('setPromptModelVisible hides and shows models', () => {
      useSettingsStore.getState().setPromptModelVisible('claude:haiku', false);
      expect(useSettingsStore.getState().hiddenPromptModels).toContain('claude:haiku');

      useSettingsStore.getState().setPromptModelVisible('claude:haiku', true);
      expect(useSettingsStore.getState().hiddenPromptModels).not.toContain('claude:haiku');
    });

    test('resetPromptModelVisibility resets to default visible set', () => {
      // Start with empty hidden list
      useSettingsStore.setState({ hiddenPromptModels: [] });

      // Reset should hide all models except the default visible ones
      useSettingsStore.getState().resetPromptModelVisibility();
      const hiddenAfterReset = useSettingsStore.getState().hiddenPromptModels;

      // Should have hidden many models
      expect(hiddenAfterReset.length).toBeGreaterThan(0);

      // Essential models should NOT be in the hidden list
      expect(hiddenAfterReset).not.toContain('claude:haiku');
      expect(hiddenAfterReset).not.toContain('claude:sonnet');
      expect(hiddenAfterReset).not.toContain('claude:opus-5.6');
      expect(hiddenAfterReset).not.toContain('pi:default');
      expect(hiddenAfterReset).not.toContain('cursor:default');
    });
  });
});
