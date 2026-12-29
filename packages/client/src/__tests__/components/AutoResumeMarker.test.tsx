import { describe, expect, mock, test } from 'bun:test';

import { AUTO_CONTINUE_MESSAGE_AUTHOR } from '@funny/shared';
import { render, screen } from '@testing-library/react';

import { AutoResumeMarker } from '@/components/thread/AutoResumeMarker';
import { TooltipProvider } from '@/components/ui/tooltip';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('AutoResumeMarker', () => {
  test('shows a divider with the resume time instead of the prompt', () => {
    render(
      <TooltipProvider>
        <AutoResumeMarker data-testid="auto-resume-m1" timestamp="2026-11-17T22:07:00.000Z" />
      </TooltipProvider>,
    );
    const marker = screen.getByTestId('auto-resume-m1');
    expect(marker).toHaveAttribute('role', 'separator');
    expect(marker).toHaveTextContent('thread.autoResumed');
    expect(marker).not.toHaveTextContent('continue');
  });

  test("says the session continued after the turn limit, for the runner's continuation", () => {
    render(
      <TooltipProvider>
        <AutoResumeMarker
          author={AUTO_CONTINUE_MESSAGE_AUTHOR}
          data-testid="auto-continue-m3"
          timestamp="2026-11-17T22:07:00.000Z"
        />
      </TooltipProvider>,
    );
    const marker = screen.getByTestId('auto-continue-m3');
    expect(marker).toHaveAttribute('role', 'separator');
    expect(marker).toHaveTextContent('thread.autoContinued');
    expect(marker).not.toHaveTextContent('thread.autoResumed');
  });

  test('says the user continued the task', () => {
    render(
      <TooltipProvider>
        <AutoResumeMarker byUser data-testid="continue-m4" timestamp="2026-11-17T22:07:00.000Z" />
      </TooltipProvider>,
    );
    expect(screen.getByTestId('continue-m4')).toHaveTextContent('thread.userContinued');
  });

  test('omits the time when the timestamp is missing or invalid', () => {
    render(
      <TooltipProvider>
        <AutoResumeMarker data-testid="auto-resume-m2" timestamp="not-a-date" />
      </TooltipProvider>,
    );
    expect(screen.getByTestId('auto-resume-m2').textContent).not.toContain('·');
  });
});
