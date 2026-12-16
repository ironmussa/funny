import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

mock.module('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect,
    variant: _variant,
    ...props
  }: {
    children: ReactNode;
    onSelect?: () => void;
    variant?: string;
  }) => (
    <button type="button" role="menuitem" onClick={() => onSelect?.()} {...props}>
      {children}
    </button>
  ),
}));

import { BrowserPanelMenu } from '@/components/browser-panel/BrowserPanelMenu';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { renderWithProviders as render } from '../helpers/render';

describe('BrowserPanelMenu', () => {
  const clearBrowserProfile = vi.fn(async () => {});

  beforeEach(() => {
    clearBrowserProfile.mockClear();
    useBrowserPanelStore.setState({ clearBrowserProfile, preferStreamed: false });
  });

  test('clearing the profile asks for confirmation first', () => {
    render(<BrowserPanelMenu canSwitchPresentation={false} />);
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile'));
    expect(clearBrowserProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile-confirm'));
    expect(clearBrowserProfile).toHaveBeenCalled();
  });

  test('cancel keeps the profile', () => {
    render(<BrowserPanelMenu canSwitchPresentation={false} />);
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile'));
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile-cancel'));
    expect(clearBrowserProfile).not.toHaveBeenCalled();
  });

  test('the streamed view is offered only while this window hosts the page', () => {
    const { unmount } = render(<BrowserPanelMenu canSwitchPresentation={false} />);
    expect(screen.queryByTestId('browser-panel-presentation-toggle')).toBeNull();
    unmount();

    render(<BrowserPanelMenu canSwitchPresentation />);
    const toggle = screen.getByTestId('browser-panel-presentation-toggle');
    expect(toggle.textContent).toContain('Show the streamed view');
    fireEvent.click(toggle);
    expect(useBrowserPanelStore.getState().preferStreamed).toBe(true);
    expect(screen.getByTestId('browser-panel-presentation-toggle').textContent).toContain(
      'Show the native page',
    );
  });
});
