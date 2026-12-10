import { beforeEach, describe, expect, test, vi } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { BrowserClearProfileButton } from '@/components/browser-panel/BrowserClearProfileButton';
import { useBrowserPanelStore } from '@/stores/browser-panel-store';

import { renderWithProviders as render } from '../helpers/render';

describe('BrowserClearProfileButton', () => {
  const clearBrowserProfile = vi.fn(async () => {});

  beforeEach(() => {
    clearBrowserProfile.mockClear();
    useBrowserPanelStore.setState({ clearBrowserProfile });
  });

  test('clearing the profile asks for confirmation first', () => {
    render(<BrowserClearProfileButton />);
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile'));
    expect(clearBrowserProfile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile-confirm'));
    expect(clearBrowserProfile).toHaveBeenCalled();
  });

  test('cancel keeps the profile', () => {
    render(<BrowserClearProfileButton />);
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile'));
    fireEvent.click(screen.getByTestId('browser-panel-clear-profile-cancel'));
    expect(clearBrowserProfile).not.toHaveBeenCalled();
  });
});
