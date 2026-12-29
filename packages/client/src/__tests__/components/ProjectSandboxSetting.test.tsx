import {
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
  vi,
  type Mock,
  mock,
} from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

interface SandboxMocks {
  connections: Array<{ id: string; provider: string; label: string }>;
  settings: null | {
    projectId: string;
    connectionId: string;
    sizeId: string;
    variant: 'base' | 'android' | 'desktop';
    mode: 'local' | 'worktree' | 'sandbox';
    factorySandbox: boolean;
    publicBackup?: boolean;
  };
  save: Mock<(...args: any[]) => any>;
  clear: Mock<(...args: any[]) => any>;
  navigate: Mock<(...args: any[]) => any>;
}

const mocks = ((): SandboxMocks => ({
  connections: [],
  settings: null,
  save: vi.fn(),
  clear: vi.fn(),
  navigate: vi.fn(),
}))();

mock.module('@/data/runner/hooks', () => ({
  useSandboxConnections: () => ({ connections: mocks.connections, loading: false }),
  useSandboxProviders: () => [
    {
      id: 'instabox',
      displayName: 'InstaBox',
      capabilities: {
        variants: [{ id: 'base' }, { id: 'android', minMemoryGb: 8 }],
        sizes: [
          { id: 'small', vcpu: 2, memoryGb: 4 },
          { id: 'default', vcpu: 4, memoryGb: 8, default: true },
          { id: 'large', vcpu: 8, memoryGb: 16 },
        ],
      },
    },
    {
      id: 'railway',
      displayName: 'Railway',
      capabilities: {
        variants: [{ id: 'base' }, { id: 'desktop' }],
        sizes: [{ id: 'default', vcpu: 4, memoryGb: 8, default: true }],
      },
    },
    {
      id: 'boat',
      displayName: 'Boat',
      capabilities: {
        variants: [{ id: 'base' }],
        sizes: [{ id: 'default', vcpu: 4, memoryGb: 8, default: true }],
      },
    },
  ],
  useProjectSandbox: () => ({
    loading: false,
    sandbox: mocks.settings ? { settings: mocks.settings, connection: undefined } : null,
  }),
}));
mock.module('@/data/runner/actions', () => ({
  saveProjectSandbox: mocks.save,
  clearProjectSandbox: mocks.clear,
}));
mock.module('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
mock.module('@/stores/auth-store', () => ({
  useAuthStore: (select: (s: { user: { id: string } }) => unknown) =>
    select({ user: { id: 'alice' } }),
}));

import { ProjectSandboxSetting } from '@/components/general-settings-project/ProjectSandboxSetting';
import { buildGithubConnection, seedGithubConnection } from '@/data/github-connection/testing';
import { projectsApi } from '@/lib/api/projects';

import { flushAsyncUpdates } from '../helpers/render';

const roleSpies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  vi.clearAllMocks();
  roleSpies.push(
    spyOn(projectsApi, 'getMyProjectRole').mockReturnValue(okAsync({ role: 'owner' }) as never),
  );
  seedGithubConnection('p1', buildGithubConnection());
  mocks.connections = [{ id: 'c1', provider: 'instabox', label: 'funny-laptop' }];
  mocks.settings = null;
  mocks.save.mockReturnValue(okAsync(null));
  mocks.clear.mockReturnValue(okAsync(null));
});

afterEach(() => {
  for (const spy of roleSpies.splice(0)) spy.mockRestore();
});

describe('ProjectSandboxSetting', () => {
  test('a project with a sandbox offers to connect GitHub, one without does not', async () => {
    seedGithubConnection('p1', buildGithubConnection({ step: 'authorize', connection: null }));
    const { unmount } = render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    expect(screen.queryByTestId('github-connect-notice')).toBeNull();
    unmount();
    mocks.settings = {
      projectId: 'p1',
      connectionId: 'c1',
      sizeId: 'default',
      variant: 'base',
      mode: 'local',
      factorySandbox: false,
    };
    render(<ProjectSandboxSetting projectId="p1" />);
    expect(await screen.findByTestId('github-connect-start')).toBeInTheDocument();
  });

  test('without connections it links to Settings > Sandboxes', async () => {
    mocks.connections = [];
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('settings-project-sandbox-add-connection'));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('/preferences/sandboxes'));
  });

  test('not configured: only the connection picker, set to None', async () => {
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    expect(screen.getByTestId('settings-project-sandbox-connection')).toHaveTextContent('None');
    expect(screen.queryByTestId('settings-project-sandbox-size')).toBeNull();
    expect(screen.queryByTestId('settings-project-factory-sandbox')).toBeNull();
  });

  test('choosing a connection starts with the sandbox off, so new threads run locally', async () => {
    // jsdom has no scrollIntoView; the open Radix Select calls it.
    Element.prototype.scrollIntoView = vi.fn();
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('settings-project-sandbox-connection'));
    const option = await screen.findByRole('option', { name: /funny-laptop/ });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
    expect(mocks.save).toHaveBeenCalledWith('p1', { mode: 'local', connectionId: 'c1' });
  });

  test('configured: the connection and size are shown', async () => {
    mocks.settings = {
      projectId: 'p1',
      connectionId: 'c1',
      sizeId: 'large',
      variant: 'base',
      mode: 'sandbox',
      factorySandbox: false,
    };
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    // The connection name and its provider, so two same-named connections differ.
    expect(screen.getByTestId('settings-project-sandbox-connection')).toHaveTextContent(
      'funny-laptop · InstaBox',
    );
    expect(screen.getByTestId('settings-project-sandbox-size')).toHaveTextContent('large');
  });

  test('the factory switch saves its own choice and keeps the thread mode', async () => {
    mocks.settings = {
      projectId: 'p1',
      connectionId: 'c1',
      sizeId: 'large',
      variant: 'base',
      mode: 'worktree',
      factorySandbox: false,
    };
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    const toggle = screen.getByTestId('settings-project-factory-sandbox');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(mocks.save).toHaveBeenCalledWith('p1', {
      mode: 'worktree',
      connectionId: 'c1',
      sizeId: 'large',
      factorySandbox: true,
    });
  });

  test('copying work to a public repository is off until its switch is turned on', async () => {
    mocks.settings = configured({ sizeId: 'large' });
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    const toggle = screen.getByTestId('settings-project-sandbox-public-backup');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(mocks.save).toHaveBeenCalledWith('p1', {
      mode: 'sandbox',
      connectionId: 'c1',
      sizeId: 'large',
      publicBackup: true,
    });
  });

  const configured = (over: Partial<NonNullable<SandboxMocks['settings']>> = {}) => ({
    projectId: 'p1',
    connectionId: 'c1',
    sizeId: 'small',
    variant: 'base' as const,
    mode: 'sandbox' as const,
    factorySandbox: false,
    publicBackup: false,
    ...over,
  });

  const pick = async (trigger: string, name: string) => {
    Element.prototype.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByTestId(trigger));
    const option = await screen.findByRole('option', { name });
    fireEvent.pointerDown(option);
    fireEvent.pointerUp(option);
    fireEvent.click(option);
  };

  test('choosing Android moves a size too small for it to the default one', async () => {
    mocks.settings = configured();
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    await pick('settings-project-sandbox-variant', 'Android');
    expect(mocks.save).toHaveBeenCalledWith('p1', {
      mode: 'sandbox',
      connectionId: 'c1',
      variant: 'android',
      sizeId: 'default',
    });
  });

  test('an Android sandbox offers only the sizes it can run on', async () => {
    mocks.settings = configured({ variant: 'android', sizeId: 'large' });
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    Element.prototype.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByTestId('settings-project-sandbox-size'));
    expect(await screen.findByTestId('settings-project-sandbox-size-default')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-project-sandbox-size-small')).toBeNull();
  });

  test('Desktop is a choice of a provider that has it, and keeps the size', async () => {
    mocks.connections = [{ id: 'c1', provider: 'railway', label: 'rail' }];
    mocks.settings = configured({ sizeId: 'default' });
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    await pick('settings-project-sandbox-variant', 'Desktop');
    expect(mocks.save).toHaveBeenCalledWith('p1', {
      mode: 'sandbox',
      connectionId: 'c1',
      variant: 'desktop',
      sizeId: 'default',
    });
  });

  test('a provider with one kind of machine shows no choice', async () => {
    mocks.connections = [{ id: 'c1', provider: 'boat', label: 'boat' }];
    mocks.settings = configured({ sizeId: 'default' });
    render(<ProjectSandboxSetting projectId="p1" />);
    await flushAsyncUpdates();
    expect(screen.getByTestId('settings-project-sandbox-size')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-project-sandbox-variant')).toBeNull();
  });
});
