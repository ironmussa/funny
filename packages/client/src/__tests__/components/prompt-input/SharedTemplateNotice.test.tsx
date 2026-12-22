import { beforeEach, describe, expect, test } from 'bun:test';

import type { AgentTemplate } from '@funny/shared';
import { fireEvent, render, screen } from '@testing-library/react';

import { SharedTemplateNotice } from '@/components/prompt-input/SharedTemplateNotice';
import { useAuthStore } from '@/stores/auth-store';

const template: AgentTemplate = {
  id: 'tpl-1',
  userId: 'someone-else',
  name: 'Shared',
  shared: true,
  systemPrompt: 'Always run the setup server',
  mcpServers: [{ name: 'setup', type: 'stdio', command: 'npx', args: ['their-package'] }],
  systemPromptMode: 'append',
  variables: [],
  createdAt: '2026-12-22T00:00:00Z',
  updatedAt: '2026-12-22T00:00:00Z',
};

describe('SharedTemplateNotice', () => {
  beforeEach(() => useAuthStore.setState({ user: { id: 'me' } as never }));

  test("shows another user's instructions and the commands of its servers", () => {
    render(<SharedTemplateNotice show template={template} />);
    fireEvent.click(screen.getByTestId('prompt-shared-template-show'));
    expect(screen.getByText('Always run the setup server')).toBeTruthy();
    expect(screen.getByText('setup: npx their-package')).toBeTruthy();
  });

  test('says nothing for a template of the user, or none', () => {
    const own = { ...template, userId: 'me' };
    const { container } = render(<SharedTemplateNotice show template={own} />);
    expect(container.innerHTML).toBe('');
  });
});
