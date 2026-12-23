import { afterEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, cleanup } from '@testing-library/react';

import { ProjectListView } from '@/components/mobile/ProjectListView';

import { flushAsyncUpdates } from '../helpers/render';

mock.module('@/components/mobile/MobileNotifications', () => ({ MobileNotifications: () => null }));
mock.module('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

describe('mobile project list header', () => {
  test('opens creation from the header and the empty state', async () => {
    const onAddProject = vi.fn();
    render(
      <ProjectListView
        projects={[]}
        onSelect={vi.fn()}
        onAddProject={onAddProject}
        onSettings={vi.fn()}
      />,
    );
    await flushAsyncUpdates();
    const buttons = screen.getAllByRole('button', { name: 'sidebar.addProject' });
    expect(buttons).toHaveLength(2);
    buttons.forEach((button) => fireEvent.click(button));
    expect(onAddProject).toHaveBeenCalledTimes(2);
  });

  test('opens the settings of funny from the header', async () => {
    const onSettings = vi.fn();
    render(
      <ProjectListView
        projects={[]}
        onSelect={vi.fn()}
        onAddProject={vi.fn()}
        onSettings={onSettings}
      />,
    );
    await flushAsyncUpdates();
    fireEvent.click(screen.getByTestId('mobile-open-preferences'));
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
