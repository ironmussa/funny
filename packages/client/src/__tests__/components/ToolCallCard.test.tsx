import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

import { flushAsyncUpdates } from '../helpers/render';
import { unmockedExport } from '../helpers/unmocked-export';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/stores/thread-context', () => ({
  useThreadProjectId: () => undefined,
  useThreadWorktreePath: () => undefined,
  useThreadWorkspacePath: () => undefined,
  useThreadSelector: () => undefined,
  ThreadProvider: unmockedExport,
  useThreadId: unmockedExport,
  useOptionalThreadId: unmockedExport,
  useThreadStatus: unmockedExport,
  useOptionalThreadProjectId: unmockedExport,
  useThreadBranch: unmockedExport,
  useThreadMessages: unmockedExport,
  useThreadEvents: unmockedExport,
  useCompactionEvents: unmockedExport,
  useThreadCore: unmockedExport,
  useActiveThreadView: unmockedExport,
  useThreadViewById: unmockedExport,
  useActiveThreadSelect: unmockedExport,
  useThreadViewSelect: unmockedExport,
  getThreadById: unmockedExport,
}));

mock.module('@/stores/project-store', () => {
  const useProjectStore = Object.assign(
    (selector: (state: { projects: never[] }) => unknown) => selector({ projects: [] }),
    { subscribe: () => () => {} },
  );
  return { useProjectStore };
});

const actualSettingsStore = { ...(await import('@/stores/settings-store')) };
mock.module('@/stores/settings-store', () => ({
  ...actualSettingsStore,
  useSettingsStore: (selector: (state: { defaultEditor: string }) => unknown) =>
    selector({ defaultEditor: 'cursor' }),
}));

mock.module('@/components/tool-cards/dispatch', () => ({
  dispatchToolCard: () => null,
}));

const { ToolCallCard } = await import('@/components/ToolCallCard');

describe('ToolCallCard', () => {
  test('suppresses ProviderError output when it duplicates the input error', async () => {
    const providerError =
      '**Provider stderr:** \u001b[2m2026-07-09T02:17:01.652760Z\u001b[0m \u001b[31mERROR\u001b[0m invalid_token';

    const { container } = render(
      <ToolCallCard name="ProviderError" input={{ error: providerError }} output={providerError} />,
    );

    expect(container.textContent).toContain('2026-07-09T02:17:01.652760Z ERROR invalid_token');
    expect(container.textContent).not.toContain('\u001b[');

    fireEvent.click(screen.getByRole('button', { name: /tools\.providerError/i }));

    expect(screen.getByText('error')).toBeInTheDocument();
    expect(container.textContent).toContain('Provider stderr:');
    expect(screen.queryByText('tools.output')).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('\u001b[');
    expect(container.innerHTML).toContain('color');
    await flushAsyncUpdates();
  });

  test('keeps ProviderError output when it adds distinct details', async () => {
    const providerError =
      '**Provider stderr:** \u001b[2m2026-07-09T02:17:01.652760Z\u001b[0m \u001b[31mERROR\u001b[0m invalid_token';

    render(
      <ToolCallCard
        name="ProviderError"
        input={{ error: providerError }}
        output={`${providerError}\nRetry failed after refresh.`}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /tools\.providerError/i }));

    expect(screen.getByText('tools.output')).toBeInTheDocument();
    expect(screen.getByText(/Retry failed after refresh/)).toBeInTheDocument();
    await flushAsyncUpdates();
  });

  test('does not crash when the summary resolves to a non-string value', async () => {
    // `getSummary`'s `as string` casts are unsafe: an MCP tool can supply a
    // non-string field (here a number), which reaches the summary untouched.
    // Stripping ANSI must not call `.replace` on it and blow up the thread view.
    expect(() =>
      render(<ToolCallCard name="some__mcp__tool" input={{ description: 12345 }} />),
    ).not.toThrow();

    fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getAllByText('12345').length).toBeGreaterThan(0);
    await flushAsyncUpdates();
  });
});
