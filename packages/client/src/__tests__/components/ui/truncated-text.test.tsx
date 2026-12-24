import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { McpToolCard } from '@/components/tool-cards/McpToolCard';
import { TooltipProvider } from '@/components/ui/tooltip';
import { TruncatedText } from '@/components/ui/truncated-text';

function setWidths(element: HTMLElement, content: number, visible: number) {
  vi.spyOn(element, 'scrollWidth', 'get').mockReturnValue(content);
  vi.spyOn(element, 'clientWidth', 'get').mockReturnValue(visible);
}

async function hover(element: HTMLElement) {
  await act(async () => {
    fireEvent.mouseEnter(element);
    fireEvent.mouseMove(element);
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

afterEach(() => vi.restoreAllMocks());

describe('TruncatedText', () => {
  test.each([
    ['opens its tooltip when the text is cut', 300, 1],
    ['opens nothing when the text fits', 100, 0],
  ])('%s', async (_name, content, tooltips) => {
    render(
      <TooltipProvider delay={0}>
        <TruncatedText text="bun test --parallel" data-testid="line" />
      </TooltipProvider>,
    );
    const line = screen.getByTestId('line');
    setWidths(line, content, 100);
    await hover(line);
    expect(screen.queryAllByRole('tooltip')).toHaveLength(tooltips);
  });

  test('opens on a text that fits when it shortens a longer one', async () => {
    render(
      <TooltipProvider delay={0}>
        <TruncatedText text="src/a.ts" fullText="/repo/src/a.ts" data-testid="line" />
      </TooltipProvider>,
    );
    const line = screen.getByTestId('line');
    setWidths(line, 100, 100);
    await hover(line);
    expect(screen.getByRole('tooltip').textContent).toBe('/repo/src/a.ts');
  });

  test('shows a command highlighted, one statement per line', async () => {
    const command = 'git status --short; ls';
    render(
      <TooltipProvider delay={0}>
        <TruncatedText
          text={command}
          tooltipCode={{ code: command, language: 'bash' }}
          data-testid="line"
        />
      </TooltipProvider>,
    );
    const line = screen.getByTestId('line');
    setWidths(line, 300, 100);
    await hover(line);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toBe('git status --short;\nls');
    await waitFor(() => expect(tooltip.querySelector('.hljs-title')?.textContent).toBe('git'));
  });
});

describe('a tool card whose text takes the pointer', () => {
  test.each(['http://localhost:5206/', 'action-failed: no page'])(
    'a click on "%s" still expands it',
    (text) => {
      render(
        <McpToolCard
          mcp={{ server: 'funny_browser', tool: 'browser_navigate' }}
          parsed={{ url: 'http://localhost:5206/' }}
          output="action-failed: no page"
          running
          displayTime={null}
        />,
      );
      fireEvent.click(screen.getByText(text));
      expect(screen.getByTestId('mcp-tool-card-toggle').getAttribute('aria-expanded')).toBe('true');
    },
  );
});
