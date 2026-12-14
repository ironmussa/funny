import { beforeEach, describe, expect, test } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

import { BrowserDownloadsMenu, downloadUrl } from '@/components/browser-panel/BrowserDownloadsMenu';
import { useBrowserDownloadsStore } from '@/stores/browser-downloads-store';

const download = (id: string, outcome: 'in-progress' | 'completed' | 'canceled', at: number) => ({
  sessionId: 's1',
  id,
  name: `${id}.csv`,
  bytes: 2048,
  outcome,
  startedAt: at,
});

describe('BrowserDownloadsMenu', () => {
  beforeEach(() => useBrowserDownloadsStore.setState({ bySession: {} }));

  test('renders nothing while the session has downloaded nothing', () => {
    const { container } = render(<BrowserDownloadsMenu sessionId="s1" />);
    expect(container).toBeEmptyDOMElement();
  });

  test('lists the session downloads, newest first, with Save only for a completed one', () => {
    const store = useBrowserDownloadsStore.getState();
    store.apply(download('old', 'completed', 1));
    store.apply(download('new', 'in-progress', 2));
    store.apply({ ...download('other', 'completed', 3), sessionId: 's2' });
    render(<BrowserDownloadsMenu sessionId="s1" />);

    expect(screen.getByTestId('browser-panel-downloads')).toHaveTextContent('2');
    fireEvent.click(screen.getByTestId('browser-panel-downloads'));
    const rows = screen.getAllByTestId(/^browser-panel-download-(old|new)$/);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'browser-panel-download-new',
      'browser-panel-download-old',
    ]);
    expect(screen.getByTestId('browser-panel-download-new')).toHaveTextContent('Downloading…');
    expect(screen.queryByTestId('browser-panel-download-save-new')).toBeNull();
    const save = screen.getByTestId('browser-panel-download-save-old');
    expect(save.getAttribute('href')).toContain('/api/browser-session/s1/downloads/old');
    expect(save.getAttribute('download')).toBe('old.csv');
  });

  test('an update replaces the download it names', () => {
    const store = useBrowserDownloadsStore.getState();
    store.apply(download('g1', 'in-progress', 1));
    store.apply(download('g1', 'completed', 1));
    expect(useBrowserDownloadsStore.getState().bySession.s1).toHaveLength(1);
    expect(useBrowserDownloadsStore.getState().bySession.s1?.[0]?.outcome).toBe('completed');
    expect(downloadUrl('s 1', 'g/1')).toContain('/api/browser-session/s%201/downloads/g%2F1');
  });
});
