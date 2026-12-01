import { afterEach, describe, expect, spyOn, test, mock } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';
import { okAsync } from 'neverthrow';

import { ProjectNameSetting } from '@/components/general-settings-project/ProjectNameSetting';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { projectsApi } from '@/lib/api/projects';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function setup() {
  const project = buildProject({ id: 'p1', name: 'Old name', path: '/repo' });
  seedProjects([project]);
  const rename = spyOn(projectsApi, 'renameProject').mockImplementation(
    (_id, name) => okAsync({ ...project, name }) as never,
  );
  spies.push(rename);
  renderWithProviders(<ProjectNameSetting projectId="p1" currentName="Old name" />);
  return { rename, input: screen.getByTestId('settings-project-name') as HTMLInputElement };
}

describe('ProjectNameSetting', () => {
  test('saves a new, trimmed name', async () => {
    const { rename, input } = setup();
    fireEvent.change(input, { target: { value: '  New name  ' } });
    fireEvent.click(screen.getByTestId('settings-project-name-save'));
    await flushAsyncUpdates();
    expect(rename).toHaveBeenCalledWith('p1', 'New name');
  });

  test('cannot save an empty or unchanged name', () => {
    const { rename, input } = setup();
    const save = screen.getByTestId('settings-project-name-save') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '   ' } });
    expect(save.disabled).toBe(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(rename).not.toHaveBeenCalled();
  });
});
