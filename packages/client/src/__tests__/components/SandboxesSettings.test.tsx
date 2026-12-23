import { beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const mocks = (() => ({
  listSandboxProviders: vi.fn(),
  addInfraConnection: vi.fn(),
  testInfraConnection: vi.fn(),
  deleteInfraConnection: vi.fn(),
  updateInfraConnection: vi.fn(),
  fetch: vi.fn(),
  storeState: {
    connections: new Array<Record<string, unknown>>(),
    loading: false,
  },
}))();

mock.module('@/lib/api', () => ({
  api: {
    listSandboxProviders: mocks.listSandboxProviders,
    addInfraConnection: mocks.addInfraConnection,
    testInfraConnection: mocks.testInfraConnection,
    deleteInfraConnection: mocks.deleteInfraConnection,
    updateInfraConnection: mocks.updateInfraConnection,
  },
}));

mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

mock.module('@/data/runner/hooks', () => ({ useSandboxConnections: () => mocks.storeState }));
mock.module('@/components/settings/ActiveSandboxes', () => ({ ActiveSandboxes: () => null }));
mock.module('@/data/runner/queries', () => ({ refreshSandboxConnections: mocks.fetch }));

import { SandboxesSettings } from '@/components/settings/SandboxesSettings';

import { flushAsyncUpdates } from '../helpers/render';

const provider = { id: 'boat', displayName: 'Boat', capabilities: { sizes: [] } };

describe('SandboxesSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.connections = [];
    mocks.storeState.loading = false;
    mocks.fetch.mockResolvedValue(undefined);
    mocks.listSandboxProviders.mockReturnValue(okAsync({ providers: [provider] }));
  });

  test('renames a connection in place: Enter saves, Escape cancels', async () => {
    mocks.storeState.connections = [
      { id: 'c1', provider: 'boat', label: 'funny-laptop', accountLabel: null },
    ];
    mocks.updateInfraConnection.mockReturnValue(okAsync({ id: 'c1', label: 'Personal Boat' }));
    render(<SandboxesSettings />);

    fireEvent.click(screen.getByTestId('sandbox-connection-rename-c1'));
    const input = screen.getByTestId('sandbox-connection-name-c1');
    fireEvent.change(input, { target: { value: 'Discarded' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('sandbox-connection-name-c1')).toBeNull();
    expect(mocks.updateInfraConnection).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('sandbox-connection-rename-c1'));
    const again = screen.getByTestId('sandbox-connection-name-c1');
    fireEvent.change(again, { target: { value: '  Personal Boat ' } });
    fireEvent.keyDown(again, { key: 'Enter' });
    await waitFor(() =>
      expect(mocks.updateInfraConnection).toHaveBeenCalledWith('c1', { label: 'Personal Boat' }),
    );
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
  });

  test('sets the maximum of machines, clears it, and refuses a number that is not one', async () => {
    mocks.storeState.connections = [
      { id: 'c1', provider: 'boat', label: 'Boat', accountLabel: null, maxMachines: 50 },
    ];
    mocks.updateInfraConnection.mockReturnValue(okAsync({ id: 'c1' }));
    render(<SandboxesSettings />);
    const input = screen.getByTestId('sandbox-connection-max-c1');
    expect(input).toHaveValue('50');
    const enter = (value: string) => {
      fireEvent.change(input, { target: { value } });
      fireEvent.blur(input);
    };

    enter('200');
    await waitFor(() =>
      expect(mocks.updateInfraConnection).toHaveBeenLastCalledWith('c1', { maxMachines: 200 }),
    );
    enter('');
    await waitFor(() =>
      expect(mocks.updateInfraConnection).toHaveBeenLastCalledWith('c1', { maxMachines: null }),
    );
    for (const wrong of ['0', '1001', '2.5', 'many', '50']) enter(wrong);
    await flushAsyncUpdates();
    expect(mocks.updateInfraConnection).toHaveBeenCalledTimes(2);
    expect(input).toHaveValue('50');
  });

  test('shows the empty state when there are no connections', async () => {
    render(<SandboxesSettings />);
    // The provider list loads on mount.
    await flushAsyncUpdates();
    expect(screen.getByText('No sandbox providers connected yet.')).toBeInTheDocument();
    expect(mocks.fetch).toHaveBeenCalled();
  });

  test('add stays disabled until a provider, name and key are filled', async () => {
    mocks.addInfraConnection.mockReturnValue(
      okAsync({
        id: 'c1',
        provider: 'boat',
        label: 'Personal',
        accountLabel: null,
        createdAt: '',
        lastValidatedAt: null,
      }),
    );
    render(<SandboxesSettings />);

    const add = screen.getByTestId('sandbox-connection-add');
    expect(add).toBeDisabled();

    fireEvent.change(screen.getByTestId('sandbox-connection-label'), {
      target: { value: ' Personal ' },
    });
    fireEvent.change(screen.getByTestId('sandbox-connection-credential'), {
      target: { value: ' key ' },
    });
    // The provider defaults to the first one once the list has loaded.
    await waitFor(() => expect(add).toBeEnabled());

    fireEvent.click(add);
    await waitFor(() =>
      expect(mocks.addInfraConnection).toHaveBeenCalledWith({
        provider: 'boat',
        label: 'Personal',
        credential: 'key',
      }),
    );
    await waitFor(() => expect(screen.getByTestId('sandbox-connection-label')).toHaveValue(''));
  });

  test('lists existing connections with their provider name', async () => {
    mocks.storeState.connections = [
      {
        id: 'c1',
        provider: 'boat',
        label: 'Personal',
        accountLabel: 'me@example.com',
        createdAt: '',
        lastValidatedAt: null,
      },
    ];
    render(<SandboxesSettings />);
    const row = screen.getByTestId('sandbox-connection-c1');
    expect(row).toHaveTextContent('Personal');
    expect(row).toHaveTextContent('me@example.com');
    await waitFor(() => expect(row).toHaveTextContent('Boat'));
  });
});
