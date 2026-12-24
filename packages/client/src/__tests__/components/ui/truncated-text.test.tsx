import { act, fireEvent, render, screen } from '@testing-library/react';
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
});

describe('a tool card whose text takes the pointer', () => {
  test.each(['http://localhost:5206/', 'the result line'])(
    'a click on "%s" still expands it',
    (text) => {
      render(
        <McpToolCard
          mcp={{ server: 'funny_browser', tool: 'browser_navigate' }}
          parsed={{ url: 'http://localhost:5206/' }}
          output="the result line"
          displayTime={null}
        />,
      );
      fireEvent.click(screen.getByText(text));
      expect(screen.getByTestId('mcp-tool-card-toggle').getAttribute('aria-expanded')).toBe('true');
    },
  );
});
