import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

import { flushAsyncUpdates } from '../helpers/render';

// funny's own settings on mobile: a list of pages, each opened at the same
// `/preferences/<page>` URL the desktop links use.

let role = 'user';

mock.module('@/stores/auth-store', () => ({
  useAuthStore: (selector: (s: unknown) => unknown) => selector({ user: { id: 'u1', role } }),
}));

mock.module('@/components/general-settings/PreferencesContent', () => ({
  PreferencesContent: ({ activePreferencesPage }: { activePreferencesPage: string }) => (
    <div data-testid="preferences-content" data-page={activePreferencesPage} />
  ),
}));

const { PreferencesView } = await import('@/components/mobile/PreferencesView');

function Location() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

async function open(route: string, onBack = () => {}) {
  render(
    <MemoryRouter initialEntries={[route]}>
      <PreferencesView onBack={onBack} />
      <Location />
    </MemoryRouter>,
  );
  await flushAsyncUpdates();
}

beforeEach(() => {
  role = 'user';
});

describe('mobile preferences', () => {
  test('opens a page from the list and goes back to it, keeping the organization', async () => {
    const onBack = vi.fn();
    await open('/acme/?view=preferences', onBack);

    fireEvent.click(screen.getByTestId('mobile-preferences-nav-sandboxes'));
    expect(screen.getByTestId('preferences-content')).toHaveAttribute('data-page', 'sandboxes');
    expect(screen.getByTestId('location')).toHaveTextContent('/acme/preferences/sandboxes');

    fireEvent.click(screen.getByTestId('mobile-preferences-page-back'));
    expect(screen.queryByTestId('preferences-content')).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent('/acme/?view=preferences');
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('mobile-preferences-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test('hides the admin pages from everyone else', async () => {
    await open('/?view=preferences');
    expect(screen.queryByTestId('mobile-preferences-nav-users')).toBeNull();
  });

  test('lists the admin pages to an admin', async () => {
    role = 'admin';
    await open('/?view=preferences');
    expect(screen.getByTestId('mobile-preferences-nav-users')).toBeInTheDocument();
  });

  test('an unknown page shows the list', async () => {
    await open('/preferences/nope');
    expect(screen.getByTestId('mobile-preferences-nav-general')).toBeInTheDocument();
  });
});
