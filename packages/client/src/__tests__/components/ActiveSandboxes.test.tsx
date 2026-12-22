import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import type { ThreadSandboxSummary } from '@/lib/api/sandboxes';

import { renderWithProviders } from '../helpers/render';

const goToThread = vi.fn();
const read: { sandboxes: ThreadSandboxSummary[] | undefined; failed: boolean } = {
  sandboxes: undefined,
  failed: false,
};

mock.module('@/data/runner/hooks', () => ({ useSandboxes: () => read }));
mock.module('@/navigation/go-to-thread', () => ({ goToThread }));

const { ActiveSandboxes } = await import('@/components/settings/ActiveSandboxes');
const { useUIStore } = await import('@/stores/ui-store');

function sandbox(overrides: Partial<ThreadSandboxSummary>): ThreadSandboxSummary {
  return {
    threadId: 't1',
    threadTitle: 'Fix login',
    projectId: 'p1',
    projectName: 'demo',
    provider: 'railway',
    connectionLabel: 'Personal',
    state: 'running',
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

const show = () => renderWithProviders(<ActiveSandboxes providerName={() => 'Railway'} />);

describe('ActiveSandboxes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    read.sandboxes = undefined;
    read.failed = false;
  });

  test('lists the ones that are on before the ones asleep, with where they run', () => {
    read.sandboxes = [sandbox({ threadId: 't2', state: 'stopped' }), sandbox({})];
    show();

    const rows = screen.getAllByTestId(/^sandbox-item-/);
    expect(rows.map((row) => row.dataset.testid)).toEqual(['sandbox-item-t1', 'sandbox-item-t2']);
    expect(rows[0]).toHaveTextContent('Fix login');
    expect(rows[0]).toHaveTextContent('demo · Railway · Personal · created just now');
    expect(rows[0]).toHaveTextContent('Running');
    expect(rows[1]).toHaveTextContent('Asleep');
    expect(screen.getByTestId('sandbox-list-summary')).toHaveTextContent('1 on, 1 asleep');
  });

  test('a row opens its thread and closes the settings', () => {
    const closeSettings = vi.fn();
    useUIStore.setState({ closeSettings });
    read.sandboxes = [sandbox({})];
    show();

    fireEvent.click(screen.getByTestId('sandbox-item-t1'));

    expect(goToThread).toHaveBeenCalledWith(expect.anything(), { id: 't1', projectId: 'p1' });
    expect(closeSettings).toHaveBeenCalled();
  });

  test('a sandbox of a deleted thread cannot be opened', () => {
    read.sandboxes = [sandbox({ threadTitle: null, projectId: null, projectName: null })];
    show();

    expect(screen.getByTestId('sandbox-item-t1')).toBeDisabled();
    expect(screen.getByTestId('sandbox-item-t1')).toHaveTextContent('Deleted thread');
  });

  test('a failed load says so instead of showing an empty list', () => {
    read.failed = true;
    show();

    expect(screen.getByTestId('sandbox-list-error')).toBeInTheDocument();
    expect(screen.queryByText('No active sandboxes.')).toBeNull();
  });
});
