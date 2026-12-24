import { describe, expect, test, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { GenericToolCard } from '@/components/tool-cards/GenericToolCard';

import { flushAsyncUpdates, renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('GenericToolCard', () => {
  test('shows an image from an ACP agent result instead of its JSON', async () => {
    const output = JSON.stringify({
      content: [
        { type: 'text', text: 'Rendered chart' },
        { type: 'image', data: 'iVBORw0K', mimeType: 'image/png' },
      ],
    });
    renderWithProviders(
      <GenericToolCard
        name="Tool"
        parsed={{}}
        output={output}
        label="render_chart"
        displayTime={null}
        summary={null}
        filePath={null}
        displayPath={null}
        isTodo={false}
        todos={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand render_chart' }));
    const img = screen.getByRole('img', { name: 'image/png' });
    expect(img).toHaveAttribute('src', 'data:image/png;base64,iVBORw0K');
    expect(screen.queryByText(/"type":"image"/)).toBeNull();
    await flushAsyncUpdates();
  });

  test('keeps the WebFetch link separate from the expand button', async () => {
    renderWithProviders(
      <GenericToolCard
        name="WebFetch"
        parsed={{ url: 'https://example.com' }}
        running
        label="Fetch URL"
        displayTime={null}
        summary="https://example.com"
        filePath={null}
        displayPath={null}
        isTodo={false}
        todos={null}
      />,
    );

    const expandButton = screen.getByRole('button', { name: 'Expand Fetch URL' });
    const link = screen.getByTestId('tool-webfetch-url');

    expect(expandButton).not.toContainElement(link);
    fireEvent.click(link);
    expect(expandButton).toHaveAttribute('aria-expanded', 'false');
    await flushAsyncUpdates();
  });

  test('shows a JSON output indented and highlighted (TaskStop)', async () => {
    const output = JSON.stringify({
      message: 'Successfully stopped task: bcqc5mdrp',
      task_id: 'bcqc5mdrp',
      task_type: 'local_bash',
    });
    const { container } = render(
      <GenericToolCard
        name="TaskStop"
        parsed={{ task_id: 'bcqc5mdrp' }}
        output={output}
        label="Stop task"
        displayTime={null}
        summary="bcqc5mdrp"
        filePath={null}
        displayPath={null}
        isTodo={false}
        todos={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand Stop task' }));

    await waitFor(() => {
      const jsonKey = Array.from(container.querySelectorAll('.language-json .hljs-attr')).find(
        (node) => node.textContent === '"task_type"',
      );
      expect(jsonKey).toBeTruthy();
    });
    expect(container.querySelector('.language-json')?.textContent).toContain(
      '\n  "task_id": "bcqc5mdrp"',
    );
  });

  test('highlights an output in the language its content looks like', async () => {
    const output = `import { describe, test, expect } from 'bun:test';

describe('StatusBadge', () => {
  const statuses: string[] = ['idle', 'pending', 'running'];
  test('renders', () => {
    expect(statuses.length).toBeGreaterThan(0);
  });
});`;
    const { container } = render(
      <GenericToolCard
        name="SomeTool"
        parsed={{}}
        output={output}
        label="Some tool"
        displayTime={null}
        summary={null}
        filePath={null}
        displayPath={null}
        isTodo={false}
        todos={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand Some tool' }));

    await waitFor(
      () => expect(container.querySelector('code.language-typescript')).not.toBeNull(),
      {
        timeout: 15_000,
      },
    );
  }, 20_000);

  test('syntax highlights JSON-valued tool parameters', async () => {
    const { container } = render(
      <GenericToolCard
        name="Grep"
        parsed={{
          parsed_cmd: [
            {
              type: 'search',
              cmd: 'rg -n "faces" model_A003_body_anchor_v3.log',
              path: 'model_A003_body_anchor_v3.log',
            },
          ],
        }}
        label="Search Code"
        displayTime={null}
        summary={null}
        filePath={null}
        displayPath={null}
        isTodo={false}
        todos={null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Expand Search Code' }));

    expect(screen.getByText('parsed_cmd')).toBeInTheDocument();
    expect(screen.getByText(/"type": "search"/)).toBeInTheDocument();

    await waitFor(() => {
      const jsonKey = Array.from(container.querySelectorAll('.language-json .hljs-attr')).find(
        (node) => node.textContent === '"type"',
      );
      expect(jsonKey).toBeTruthy();
    });
  });
});
