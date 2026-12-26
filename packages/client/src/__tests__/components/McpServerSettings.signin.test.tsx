import { afterEach, beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

const startMcpOAuth = (() => vi.fn())();
const signOut = vi.fn();
const NOTES = { name: 'notes', type: 'http', url: 'https://mcp.test/', status: 'needs_auth' };
let servers: Array<Record<string, unknown>> = [NOTES];
let connections: McpConnectionSummary[] = [];
let listFails = false;

mock.module('@/lib/api', () => ({
  api: {
    listMcpServers: () => okAsync({ servers }),
    getRecommendedMcpServers: () => okAsync({ servers: [] }),
    startMcpOAuth,
  },
}));

mock.module('@/lib/api/mcp-connections', () => ({
  mcpConnectionsApi: {
    list: () =>
      listFails ? errAsync({ type: 'INTERNAL', message: 'offline' }) : okAsync(connections),
    signOut,
  },
}));

import { McpServerSettings } from '@/components/McpServerSettings';
import { createDataLayer } from '@/data/data-layer';
import { buildProject, withProjects } from '@/data/projects/testing';
import { replaceDataLayer } from '@/data/runtime';
import type { McpConnectionSummary } from '@/lib/api/mcp-connections';
import { useProjectStore } from '@/stores/project-store';

const open = vi.spyOn(window, 'open');

describe('signing in to an MCP server', () => {
  beforeEach(() => {
    replaceDataLayer(createDataLayer({ userId: 'user-1', orgId: null }));
    servers = [NOTES];
    connections = [];
    listFails = false;
    signOut.mockReset();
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

  const signedIn = (changes: Partial<McpConnectionSummary> = {}): McpConnectionSummary => ({
    id: 'mc1',
    serverName: 'notes',
    serverUrl: 'https://mcp.test',
    state: 'active',
    ...changes,
  });

  test('a signed-in server says so and asks for nothing, whatever its CLI found', async () => {
    connections = [signedIn()];
    servers = [{ ...NOTES, status: 'error' }];
    render(<McpServerSettings />);
    expect(await screen.findByTestId('mcp-sign-in-notes')).toHaveTextContent('Signed in');
    expect(screen.queryByTestId('mcp-oauth-notes')).toBeNull();
    expect(screen.queryByTestId('mcp-status-error-notes')).toBeNull();
    expect(screen.queryByTestId('mcp-other-sign-ins')).toBeNull();
  });

  test('a sign-in that cannot be renewed says until when', async () => {
    connections = [signedIn({ endsAt: '2027-03-04T12:00:00.000Z' })];
    render(<McpServerSettings />);
    expect(await screen.findByTestId('mcp-sign-in-notes')).toHaveTextContent(/until .*2027/);
  });

  test('one that ended is asked for again, also when the CLI reports the server as fine', async () => {
    connections = [signedIn({ state: 'ended' })];
    servers = [{ ...NOTES, status: 'ok' }];
    render(<McpServerSettings />);
    expect(await screen.findByTestId('mcp-oauth-notes')).toHaveTextContent('Sign in again');
  });

  test('an expired token in the configuration shows as failed, and can be replaced', async () => {
    servers = [{ ...NOTES, status: 'error' }];
    render(<McpServerSettings />);
    expect(await screen.findByTestId('mcp-oauth-notes')).toHaveTextContent('Sign in');
  });

  test('a changed address needs its own sign-in; the old one is listed apart', async () => {
    connections = [signedIn({ serverUrl: 'https://old.test/' })];
    render(<McpServerSettings />);
    expect(await screen.findByTestId('mcp-oauth-notes')).toBeInTheDocument();
    expect(await screen.findByTestId('mcp-other-sign-ins')).toHaveTextContent('https://old.test/');
  });

  test('sign-ins that cannot be read say so, and are read again on request', async () => {
    connections = [signedIn()];
    listFails = true;
    render(<McpServerSettings />);
    const retry = await screen.findByTestId('mcp-sign-ins-retry', {}, { timeout: 5000 });
    listFails = false;
    fireEvent.click(retry);
    expect(await screen.findByTestId('mcp-sign-in-notes')).toHaveTextContent('Signed in');
    expect(screen.queryByTestId('mcp-sign-ins-error')).toBeNull();
  });

  test('signing out removes it, and a failure is shown', async () => {
    connections = [signedIn()];
    signOut.mockReturnValueOnce(errAsync({ type: 'INTERNAL', message: 'Could not sign out' }));
    render(<McpServerSettings />);
    fireEvent.click(await screen.findByTestId('mcp-sign-out-notes'));
    expect(await screen.findByText('Could not sign out')).toBeInTheDocument();

    signOut.mockImplementation(() => {
      connections = [];
      return okAsync({ ok: true });
    });
    fireEvent.click(screen.getByTestId('mcp-sign-out-notes'));
    expect(await screen.findByTestId('mcp-oauth-notes')).toBeInTheDocument();
    expect(screen.queryByText('Could not sign out')).toBeNull();
    expect(signOut).toHaveBeenCalledWith('p1', 'mc1');
  });
});
