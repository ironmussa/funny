import { describe, expect, mock, test } from 'bun:test';

import { screen } from '@testing-library/react';

import { PromptFooterBar } from '@/components/prompt-input/PromptFooterBar';
import { buildThread } from '@/data/threads/testing';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const thread = buildThread({ id: 't1', projectId: 'p1', title: 'T', status: 'idle' });

function renderFooter() {
  renderWithProviders(
    <PromptFooterBar
      isNewThread={false}
      runtimeModes={[]}
      runtime="local"
      onRuntimeChange={() => {}}
      powerlineThread={thread}
      powerlineProjectName="funny"
      onRequestCompact={() => {}}
    />,
  );
}

describe('PromptFooterBar', () => {
  // The context widget is a 24px (h-6) button in `text-compact`. When it shows
  // up beside a smaller powerline, the row grew and pushed the prompt box up.
  test("the powerline has the context widget's height and font, before the widget shows", () => {
    renderFooter();
    expect(screen.queryByTestId('prompt-context-pct')).toBeNull();

    const powerline = screen.getByTestId('prompt-powerline');
    const html = powerline.outerHTML;
    expect(html).toContain('text-compact');
    expect(html).not.toContain('text-2xs');
    expect(powerline.closest('.min-h-6')).not.toBeNull();
  });
});
