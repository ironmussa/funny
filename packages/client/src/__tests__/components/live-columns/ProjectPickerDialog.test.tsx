import { beforeEach, describe, expect, test } from 'bun:test';

import { act, fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';

import { ProjectPickerDialog } from '@/components/live-columns/ProjectPickerDialog';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';

import { renderWithProviders } from '../../helpers/render';

const renderPicker = (preselectedThreadId?: string | null) =>
  renderWithProviders(
    <ProjectPickerDialog
      open
      onOpenChange={() => {}}
      onSelect={() => {}}
      preselectedThreadId={preselectedThreadId}
    />,
  );

describe('ProjectPickerDialog preselection', () => {
  beforeEach(() => {
    // cmdk scrolls the selected item into view; happy-dom has no scrollIntoView.
    Element.prototype.scrollIntoView ??= () => {};
    seedProjects([
      buildProject({ id: 'p1', name: 'Alpha', path: '/repo/alpha' }),
      buildProject({ id: 'p2', name: 'Beta', path: '/repo/beta' }),
    ]);
    seedProjectThreads({ p2: [buildThread({ id: 't2', projectId: 'p2' })] });
  });

  test("opens on the given thread's project (Alt+Shift+N from a thread of that project)", () => {
    renderPicker('t2');
    expect(screen.getByTestId('grid-project-pick-p2')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('grid-project-pick-p1')).toHaveAttribute('data-selected', 'false');
  });

  test('without one, the first project is highlighted', () => {
    renderPicker(null);
    expect(screen.getByTestId('grid-project-pick-p1')).toHaveAttribute('data-selected', 'true');
  });
});

describe('ProjectPickerDialog focus', () => {
  function PromptAndPicker() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <textarea data-testid="other-prompt" />
        <button type="button" data-testid="open-picker" onClick={() => setOpen(true)} />
        <ProjectPickerDialog open={open} onOpenChange={setOpen} onSelect={() => {}} />
      </>
    );
  }
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));

  async function openFromPrompt() {
    Element.prototype.scrollIntoView ??= () => {};
    seedProjects([buildProject({ id: 'p1', name: 'Alpha', path: '/repo/alpha' })]);
    renderWithProviders(<PromptAndPicker />);
    const prompt = screen.getByTestId('other-prompt');
    act(() => prompt.focus());
    fireEvent.click(screen.getByTestId('open-picker'));
    await settle();
    expect(document.activeElement).toBe(screen.getByTestId('grid-project-picker-search'));
    return prompt;
  }

  // Regression: what was typed for the new thread landed in the prompt the user came from.
  test('a pick does not give the focus back to the prompt the user came from', async () => {
    const prompt = await openFromPrompt();
    fireEvent.click(screen.getByTestId('grid-project-pick-p1'));
    await settle();
    expect(screen.queryByTestId('grid-project-picker-search')).toBeNull();
    expect(document.activeElement).not.toBe(prompt);
  });

  test('closing it without a pick does', async () => {
    const prompt = await openFromPrompt();
    fireEvent.keyDown(screen.getByTestId('grid-project-picker-search'), { key: 'Escape' });
    await settle();
    expect(document.activeElement).toBe(prompt);
  });
});
