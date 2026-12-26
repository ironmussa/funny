import { expect, mock, test } from 'bun:test';

import type { ThreadEvent } from '@funny/shared';
import { screen } from '@testing-library/react';

import { AutomationFailedCard } from '@/components/thread/AutomationFailedCard';
import { buildGroupedRenderItems } from '@/lib/render-items';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const event: ThreadEvent = {
  id: 'ev-1',
  threadId: 't-1',
  type: 'automation:failed',
  data: JSON.stringify({ message: 'No issue was opened: not valid JSON.' }),
  createdAt: '2026-12-26T04:40:00.000Z',
};

// A live event carries its data as text; a loaded thread's are already decoded.
test.each([
  ['live', event],
  ['loaded', { ...event, data: JSON.parse(event.data) }],
])(
  "a failed automation run is a row of its thread's timeline that says why (%s)",
  (_how, event) => {
    const items = buildGroupedRenderItems([], [event]);
    expect(items.map((item) => item.type)).toEqual(['thread-event']);

    renderWithProviders(<AutomationFailedCard event={event} />);
    expect(screen.getByTestId('automation-failed-card-ev-1')).toHaveTextContent(
      'No issue was opened: not valid JSON.',
    );
  },
);
