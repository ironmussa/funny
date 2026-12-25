import { describe, expect, mock, setDefaultTimeout, test } from 'bun:test';

import type { QueuedMessage } from '@funny/shared';
import { fireEvent, screen } from '@testing-library/react';

import { PromptQueue } from '@/components/prompt-input/QueueIndicator';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

setDefaultTimeout(60_000);

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const message: QueuedMessage = {
  id: 'q1',
  threadId: 't1',
  content: 'Look at this',
  imageCount: 2,
  sortOrder: 0,
  createdAt: '2026-12-25T00:00:00.000Z',
};

const queueOf = (messages: QueuedMessage[]) => (
  <PromptQueue queuedCount={messages.length} queuedMessages={messages} queueLoading={false} />
);

describe("a queued message's images", () => {
  test('a click on the image chip opens the viewer, which outlives the queue row', () => {
    const { rerender } = renderWithProviders(queueOf([message]));
    expect(screen.queryByTestId('image-lightbox')).toBeNull();

    fireEvent.click(screen.getByTestId('queue-images-q1'));
    const src = () => screen.getByTestId('lightbox-image').getAttribute('src');
    expect(src()).toBe('/api/threads/t1/queue/q1/images/0');
    expect(screen.getByText('1 / 2')).toBeTruthy();

    // The agent took the message while the user looks at its image.
    rerender(queueOf([]));
    expect(screen.queryByTestId('queue-item-q1')).toBeNull();
    expect(src()).toBe('/api/threads/t1/queue/q1/images/0');
  });

  test('a message without images has no chip', () => {
    renderWithProviders(queueOf([{ ...message, imageCount: undefined }]));
    expect(screen.queryByTestId('queue-images-q1')).toBeNull();
  });
});
