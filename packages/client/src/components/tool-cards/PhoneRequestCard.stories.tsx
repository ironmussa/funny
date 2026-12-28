import type { PhoneRequestView } from '@funny/shared/phone-connect';
import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { buildPhoneRequest, seedPhoneRequest } from '@/data/phone-requests/testing';
import { cn } from '@/lib/utils';
import { ThreadProvider } from '@/stores/thread-context';

import { PhoneRequestCard } from './PhoneRequestCard';

function render(overrides: Partial<PhoneRequestView>, themeClass?: string) {
  const view = buildPhoneRequest(overrides);
  seedPhoneRequest(view);
  return (
    <ThreadProvider threadId={view.threadId}>
      <div className={cn('bg-background text-foreground max-w-xl p-2', themeClass)}>
        <PhoneRequestCard requestId={view.id} />
      </div>
    </ThreadProvider>
  );
}

const meta = {
  title: 'Tool cards/PhoneRequestCard',
  component: PhoneRequestCard,
  parameters: { layout: 'padded' },
  args: { requestId: 'phone-1' },
} satisfies Meta<typeof PhoneRequestCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The agent waits: the owner connects a phone, or declines. */
export const OwnerAnswers: Story = { render: () => render({ id: 'story-pending' }) };

export const OwnerAnswersDark: Story = {
  render: () => render({ id: 'story-dark' }, 'dark theme-one-dark'),
};

export const Connected: Story = {
  render: () =>
    render({ id: 'story-connected', state: 'connected', serial: 'R58M1', model: 'Pixel_8' }),
};

export const Declined: Story = {
  render: () => render({ id: 'story-declined', state: 'declined' }),
};

export const Expired: Story = { render: () => render({ id: 'story-expired', state: 'expired' }) };

export const Cancelled: Story = {
  render: () => render({ id: 'story-cancelled', state: 'cancelled', reason: null }),
};
