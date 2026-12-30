import type { Meta, StoryObj } from '@storybook/react-vite';

import '@/i18n/config';
import { buildSecretRequest, seedSecretRequest } from '@/data/secret-requests/testing';
import type { SecretRequestView } from '@/lib/api/secret-requests';
import { ThreadProvider } from '@/stores/thread-context';

import { SecretRequestCard } from './SecretRequestCard';

/** What `funny_request_secret` printed: only the request id. */
const output = (id: string) =>
  JSON.stringify({
    content: [{ type: 'text', text: `secret_request: ${id}\nAsked the user for a secret.` }],
  });

function render(view: SecretRequestView) {
  seedSecretRequest(view);
  return (
    <ThreadProvider threadId={view.threadId}>
      <div className="max-w-xl">
        <SecretRequestCard output={output(view.id)} />
      </div>
    </ThreadProvider>
  );
}

const meta = {
  title: 'Tool cards/SecretRequestCard',
  component: SecretRequestCard,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof SecretRequestCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The thread owner is asked for a value that becomes a project secret. */
export const OwnerAnswers: Story = {
  render: () => render(buildSecretRequest({ id: 'story-owner' })),
};

/** An admin may share it with the project; the thread runs in a sandbox. */
export const OwnerSharesInSandbox: Story = {
  render: () =>
    render(
      buildSecretRequest({
        id: 'story-share',
        canShare: true,
        sandbox: true,
        replacesPersonal: true,
      }),
    ),
};

/** A one-off value for a command, written to a file for 24 hours. */
export const FileDelivery: Story = {
  render: () =>
    render(
      buildSecretRequest({
        id: 'story-file',
        name: 'ADB_PAIRING_CODE',
        reason: 'Pair the test phone with adb',
        delivery: 'file',
      }),
    ),
};

/** The agent asks to delete the owner's personal secret (`funny_delete_secret`). */
export const DeletePersonal: Story = {
  render: () =>
    render(
      buildSecretRequest({
        id: 'story-delete',
        reason: 'You rotated the key; nothing uses this one',
        delivery: 'delete',
      }),
    ),
};

/** Deleting a shared secret takes it from every member. */
export const DeleteShared: Story = {
  render: () =>
    render(
      buildSecretRequest({
        id: 'story-delete-shared',
        reason: 'The Stripe account was closed',
        delivery: 'delete',
        shared: true,
      }),
    ),
};

/** Someone the thread is shared with sees the request, with no input. */
export const SeenBySharee: Story = {
  render: () => render(buildSecretRequest({ id: 'story-sharee', canAnswer: false })),
};

/** Answered: the card stays as a record. */
export const Answered: Story = {
  render: () =>
    render(
      buildSecretRequest({
        id: 'story-done',
        state: 'delivered',
        canAnswer: false,
        answeredAt: '2026-12-03T10:02:00.000Z',
      }),
    ),
};

/** Declined by the owner. */
export const Declined: Story = {
  render: () =>
    render(buildSecretRequest({ id: 'story-declined', state: 'declined', canAnswer: false })),
};

/** The server refused the request (a reserved name): no card to answer. */
export const Refused: Story = {
  args: {
    output: JSON.stringify({
      content: [
        { type: 'text', text: 'This name is reserved: funny, git or the agent provider uses it.' },
      ],
      isError: true,
    }),
  },
  decorators: [
    (Story) => (
      <ThreadProvider threadId="thread-1">
        <div className="max-w-xl">
          <Story />
        </div>
      </ThreadProvider>
    ),
  ],
};
