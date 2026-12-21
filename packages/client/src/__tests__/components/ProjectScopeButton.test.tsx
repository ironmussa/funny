import { afterEach, describe, expect, mock, test } from 'bun:test';

import { cleanup, screen } from '@testing-library/react';

import { renderWithProviders } from '../helpers/render';

let mockProjects = [
  { id: 'p1', name: 'Alpha', color: '#22c55e' },
  { id: 'p2', name: 'Beta', color: '#3b82f6' },
];
let mockScopeIds: string[] = [];

mock.module('@/data/projects/hooks', () => ({
  useProjects: () => mockProjects,
}));

mock.module('@/hooks/use-project-scope', () => ({
  useProjectScope: () => ({ projectIds: mockScopeIds }),
}));

const { ProjectScopeButton } = await import('@/components/project-scope/ProjectScopeButton');
const { useSidebarProjectStore } = await import('@/stores/sidebar-project-store');

afterEach(() => {
  cleanup();
  mockScopeIds = [];
  useSidebarProjectStore.setState({ scratchPicked: false });
});

describe('ProjectScopeButton', () => {
  test('shows no indicator when nothing is picked', () => {
    renderWithProviders(<ProjectScopeButton testId="scope-btn" />);
    expect(screen.queryByTestId('scope-btn-color')).toBeNull();
    expect(screen.queryByTestId('scope-btn-active')).toBeNull();
    expect(screen.queryByTestId('scope-btn-count')).toBeNull();
  });

  test('shows the project color dot at the bottom when one project is picked', () => {
    mockScopeIds = ['p1'];
    renderWithProviders(<ProjectScopeButton testId="scope-btn" />);
    const dot = screen.getByTestId('scope-btn-color');
    expect(dot.style.getPropertyValue('--project-dot')).toBe('#22c55e');
    expect(screen.queryByTestId('scope-btn-count')).toBeNull();
  });

  test('shows a bottom signal dot instead of a count badge when multiple projects are picked', () => {
    mockScopeIds = ['p1', 'p2'];
    renderWithProviders(<ProjectScopeButton testId="scope-btn" />);
    expect(screen.getByTestId('scope-btn-active')).toBeInTheDocument();
    expect(screen.queryByTestId('scope-btn-color')).toBeNull();
    expect(screen.queryByTestId('scope-btn-count')).toBeNull();
    expect(screen.getByTestId('scope-btn')).toHaveAttribute('data-picked-count', '2');
  });

  test('shows a bottom signal dot when only Quick Chats is picked', () => {
    useSidebarProjectStore.setState({ scratchPicked: true });
    renderWithProviders(<ProjectScopeButton testId="scope-btn" />);
    expect(screen.getByTestId('scope-btn-active')).toBeInTheDocument();
    expect(screen.queryByTestId('scope-btn-count')).toBeNull();
  });
});
