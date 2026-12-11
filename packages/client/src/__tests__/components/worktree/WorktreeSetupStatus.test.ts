import { describe, expect, test } from 'bun:test';

import type { GitProgressStep } from '@/components/GitProgressModal';
import { worktreeSetupState } from '@/components/worktree/WorktreeSetupStatus';

const step = (status: GitProgressStep['status']): GitProgressStep => ({
  id: 'create',
  label: 'Creating worktree',
  status,
});

describe('worktreeSetupState', () => {
  test('shows while the thread is setting up its worktree, steps or not', () => {
    expect(worktreeSetupState('setting_up', [])).toBe('running');
    expect(worktreeSetupState('setting_up', [step('running')])).toBe('running');
  });

  test('keeps a failed step visible after the thread left setting_up', () => {
    expect(worktreeSetupState('failed', [step('completed'), step('failed')])).toBe('failed');
  });

  test('hides once the setup is done', () => {
    expect(worktreeSetupState('pending', [])).toBe('hidden');
    expect(worktreeSetupState('running', [])).toBe('hidden');
  });
});
