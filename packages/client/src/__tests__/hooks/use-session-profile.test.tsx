import { beforeEach, expect, test } from 'bun:test';

import type { ProfileResponse } from '@funny/shared/contracts/profile';
import { act, render, screen } from '@testing-library/react';
import { ThemeProvider, useTheme } from 'next-themes';

import { createDataLayer } from '@/data/data-layer';
import { writeProfile } from '@/data/profile/queries';
import { replaceDataLayer } from '@/data/runtime';
import { useSessionProfile } from '@/hooks/use-session-profile';

import { flushAsyncUpdates } from '../helpers/render';

function Probe() {
  useSessionProfile(true);
  const { theme, setTheme } = useTheme();
  return (
    <button type="button" onClick={() => setTheme('dracula')}>
      {theme}
    </button>
  );
}

async function renderApp() {
  render(
    <ThemeProvider attribute="class" themes={['minimal', 'dracula']} defaultTheme="one-dark">
      <Probe />
    </ThemeProvider>,
  );
  await flushAsyncUpdates();
}

beforeEach(() => {
  localStorage.clear();
  replaceDataLayer(createDataLayer({ userId: 'u1' }));
  // SAFETY: the hook reads only these fields; the settings store defaults the rest.
  writeProfile({ setupCompleted: true, theme: 'minimal' } as ProfileResponse);
});

test('the saved theme is applied when the session starts', async () => {
  await renderApp();
  expect(screen.getByRole('button')).toHaveTextContent('minimal');
});

test('a theme the user picks stays: the loaded profile is not applied again', async () => {
  await renderApp();
  act(() => screen.getByRole('button').click());
  await flushAsyncUpdates();
  expect(screen.getByRole('button')).toHaveTextContent('dracula');
  expect(localStorage.getItem('theme')).toBe('dracula');
});

test('a theme picked in another window stays, and is not written back', async () => {
  await renderApp();
  localStorage.setItem('theme', 'dracula');
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: 'dracula' }));
  });
  await flushAsyncUpdates();
  expect(screen.getByRole('button')).toHaveTextContent('dracula');
  expect(localStorage.getItem('theme')).toBe('dracula');
});
