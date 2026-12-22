import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const startMcpOAuth = (() => vi.fn())();

mock.module('@/lib/api', () => ({
  api: {
    listMcpServers: () =>
      okAsync({
        servers: [{ name: 'notes', type: 'http', url: 'https://mcp.test/', status: 'needs_auth' }],
      }),
    getRecommendedMcpServers: () => okAsync({ servers: [] }),
    startMcpOAuth,
  },
}));

import { McpServerSettings } from '@/components/McpServerSettings';
import { buildProject, withProjects } from '@/data/projects/testing';
import { useProjectStore } from '@/stores/project-store';

const open = vi.spyOn(window, 'open');

describe('signing in to an MCP server', () => {
  beforeEach(() => {
    open.mockReset();
    open.mockReturnValue(null);
    useProjectStore.setState(
      withProjects({
        projects: [buildProject({ id: 'p1', name: 'P1' })],
        selectedProjectId: 'p1',
      }),
    );
  });
  afterEach(() => startMcpOAuth.mockReset());

  const authenticate = async () => {
    render(<McpServerSettings />);
    fireEvent.click(await screen.findByTestId('mcp-oauth-notes'));
  };

  test('names the server that gets the token before another host’s sign-in page opens', async () => {
    const authUrl = 'https://accounts.example.com/authorize';
    startMcpOAuth.mockReturnValue(
      okAsync({
        authUrl,
        confirm: { serverHost: 'mcp.test', signInHosts: ['accounts.example.com'] },
      }),
    );
    await authenticate();

    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('mcp.test');
    expect(dialog).toHaveTextContent('accounts.example.com');
    expect(open).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(open).toHaveBeenCalledWith(authUrl, 'mcp-oauth', expect.any(String));
  });

  test('opens nothing when the member cancels', async () => {
    startMcpOAuth.mockReturnValue(
      okAsync({
        authUrl: 'https://accounts.example.com/authorize',
        confirm: { serverHost: 'mcp.test', signInHosts: ['accounts.example.com'] },
      }),
    );
    await authenticate();
    fireEvent.click(await screen.findByTestId('confirm-dialog-cancel'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(open).not.toHaveBeenCalled();
  });

  test('never opens an address that is not a web page', async () => {
    startMcpOAuth.mockReturnValue(okAsync({ authUrl: 'javascript:alert(1)' }));
    await authenticate();
    expect(await screen.findByText(/Authentication failed/)).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  });
});
