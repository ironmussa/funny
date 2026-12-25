import { afterEach, beforeEach, describe, expect, test, mock } from 'bun:test';

import { act, render, screen, cleanup } from '@testing-library/react';

mock.module('@/components/browser-panel/BrowserUrlBar', () => ({
  BrowserUrlBar: () => <div>URL bar</div>,
}));
mock.module('@/components/browser-panel/BrowserViewport', () => ({
  BrowserViewport: () => <div>Viewport</div>,
}));
mock.module('@/components/browser-panel/ToolToolbar', () => ({
  ToolToolbar: () => <div>Annotation tools</div>,
}));
mock.module('@/components/browser-panel/AnnotationList', () => ({
  AnnotationList: () => <div>Annotation list</div>,
}));
mock.module('@/components/browser-panel/SendDialog', () => ({
  BrowserPanelFooter: () => <button>Send annotations</button>,
}));

import { BrowserPanel } from '@/components/browser-panel/BrowserPanel';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

describe('browser annotation mode', () => {
  beforeEach(() => {
    useBrowserPanelStore.getState().reset();
    useBrowserPanelStore.setState({
      open: true,
      sessionId: 'thread:t1',
      sessionThreadId: 't1',
      sessionStatus: 'ready',
    });
  });
  afterEach(cleanup);

  test('shows tools immediately on takeover and hides them when handing back', () => {
    useBrowserPanelStore.getState().addAnnotation({ kind: 'pin', x: 1, y: 1, note: '' });
    render(<BrowserPanel />);
    expect(screen.queryByText('Annotation tools')).toBeNull();
    expect(screen.queryByText('Annotation list')).toBeNull();
    expect(screen.queryByText('Send annotations')).toBeNull();

    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'user'));
    expect(screen.queryByTestId('browser-panel-annotation-mode')).toBeNull();
    expect(screen.getByText('Annotation tools')).toBeTruthy();
    expect(screen.getByText('Annotation list')).toBeTruthy();
    expect(screen.getByText('Send annotations')).toBeTruthy();

    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'agent'));
    expect(screen.queryByText('Annotation tools')).toBeNull();
    expect(screen.queryByText('Annotation list')).toBeNull();
    expect(screen.queryByText('Send annotations')).toBeNull();

    act(() => useBrowserPanelStore.getState().setSessionController('thread:t1', 'user'));
    expect(screen.getByText('Annotation tools')).toBeTruthy();
  });

  test('shows the list and Send only once there is an annotation', () => {
    useBrowserPanelStore.setState({ controller: 'user', tool: 'browse' });
    render(<BrowserPanel />);
    expect(screen.queryByText('Annotation list')).toBeNull();
    expect(screen.queryByText('Send annotations')).toBeNull();
    expect(screen.queryByTestId('browser-panel-annotation-room')).toBeNull();

    // Picking a tool keeps the room free, so the page does not move under the first mark.
    act(() => useBrowserPanelStore.setState({ tool: 'draw' }));
    expect(screen.getByTestId('browser-panel-annotation-room')).toBeTruthy();
    expect(screen.queryByText('Send annotations')).toBeNull();

    act(() => {
      useBrowserPanelStore.getState().addAnnotation({ kind: 'pin', x: 1, y: 1, note: '' });
    });
    expect(screen.queryByTestId('browser-panel-annotation-room')).toBeNull();
    expect(screen.getByText('Annotation list')).toBeTruthy();
    expect(screen.getByText('Send annotations')).toBeTruthy();
  });

  test('waits for the session to be ready before showing tools', () => {
    useBrowserPanelStore.setState({ controller: 'user', sessionStatus: 'spawning' });
    render(<BrowserPanel />);
    expect(screen.queryByText('Annotation tools')).toBeNull();
    act(() => useBrowserPanelStore.getState().setSessionStatus('ready'));
    expect(screen.getByText('Annotation tools')).toBeTruthy();
  });
});
