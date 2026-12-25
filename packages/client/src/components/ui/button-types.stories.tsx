import type { Meta, StoryObj } from '@storybook/react-vite';
import { Check, Copy, List, Play, RotateCcw, Send, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { EventCard, EventCardHeader } from '@/components/thread/EventCard';
import { Button } from '@/components/ui/button';

const meta = {
  title: 'UI/Button types',
  component: Button,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

interface ButtonType {
  name: string;
  variant: string;
  use: string;
  examples: ReactNode;
}

const TYPES: ButtonType[] = [
  {
    name: 'Primary',
    variant: 'default',
    use: 'The action that moves the work forward. At most one per card, dialog or form.',
    examples: (
      <>
        <Button size="xs">
          <Send /> Respond
        </Button>
        <Button size="xs" disabled>
          <Send /> Respond
        </Button>
        <Button size="xs" loading>
          Sending
        </Button>
      </>
    ),
  },
  {
    name: 'Secondary',
    variant: 'outline',
    use: 'Another valid choice beside the primary, or the only action of a card that does not need one.',
    examples: (
      <>
        <Button size="xs" variant="outline">
          Open Code Tour
        </Button>
        <Button size="xs" variant="outline" disabled>
          Open Code Tour
        </Button>
      </>
    ),
  },
  {
    name: 'Dismiss',
    variant: 'ghost',
    use: 'Says no or leaves: cancel, decline, discard. Always to the left of the primary.',
    examples: (
      <>
        <Button size="xs" variant="ghost">
          Discard
        </Button>
        <Button size="xs" variant="ghost" disabled>
          Discard
        </Button>
      </>
    ),
  },
  {
    name: 'Utility',
    variant: 'muted',
    use: 'A tool on the content, quiet until hovered: undo, copy, close, expand. Icon alone or with a label.',
    examples: (
      <>
        <Button size="xs" variant="muted">
          <RotateCcw /> Undo
        </Button>
        <Button size="icon-xs" variant="muted" aria-label="Copy">
          <Copy />
        </Button>
        <Button size="icon-xs" variant="muted" aria-label="Close">
          <X />
        </Button>
      </>
    ),
  },
  {
    name: 'Toggle',
    variant: 'muted / pressed',
    use: 'A utility that stays on: a view mode, a search option.',
    examples: (
      <>
        <Button size="icon-xs" variant="muted" aria-label="List view, off" aria-pressed={false}>
          <List />
        </Button>
        <Button size="icon-xs" variant="pressed" aria-label="List view, on" aria-pressed>
          <List />
        </Button>
      </>
    ),
  },
  {
    name: 'Link',
    variant: 'link',
    use: 'Goes somewhere else from inside a sentence.',
    examples: (
      <Button size="inline" variant="link">
        Open the model settings
      </Button>
    ),
  },
];

/** The six types a button can be, by what it does. Choose the type first, then the size. */
export const Types: Story = {
  render: () => (
    <div className="bg-background text-foreground max-w-5xl divide-y" data-testid="button-types">
      {TYPES.map((type) => (
        <div key={type.name} className="grid grid-cols-[9rem_1fr_21rem] items-center gap-6 py-4">
          <div>
            <p className="text-sm font-semibold">{type.name}</p>
            <p className="text-muted-foreground font-mono text-xs">{type.variant}</p>
          </div>
          <p className="text-muted-foreground text-sm">{type.use}</p>
          <div className="flex items-center gap-2">{type.examples}</div>
        </div>
      ))}
    </div>
  ),
};

function Example({ title, children }: { title: string; children: ReactNode }) {
  return (
    <EventCard>
      <EventCardHeader className="justify-between">
        <span className="text-foreground font-medium">{title}</span>
        <div className="flex shrink-0 items-center gap-1">{children}</div>
      </EventCardHeader>
    </EventCard>
  );
}

/** Where each type goes in the conversation's cards: `xs`, on the right, the primary last. */
export const InCards: Story = {
  render: () => (
    <div
      className="bg-background text-foreground flex max-w-2xl flex-col gap-3"
      data-testid="button-types-in-cards"
    >
      <Example title="43 files changed">
        <Button size="xs" variant="muted">
          <RotateCcw /> Undo
        </Button>
      </Example>
      <Example title="Code tour">
        <Button size="xs" variant="outline">
          Open Code Tour
        </Button>
      </Example>
      <Example title="Question">
        <Button size="xs" disabled>
          <Send /> Respond
        </Button>
      </Example>
      <Example title="While you were away">
        <Button size="icon-xs" variant="muted" aria-label="Dismiss">
          <X />
        </Button>
      </Example>
      <Example title="Message from another thread">
        <Button size="xs" variant="ghost">
          Discard
        </Button>
        <Button size="xs">Send to the agent</Button>
      </Example>
      <Example title="Permission required">
        <Button size="xs" variant="ghost">
          Deny
        </Button>
        <Button size="xs" variant="outline">
          Always allow
        </Button>
        <Button size="xs">
          <Check /> Allow once
        </Button>
      </Example>
      <Example title="Task interrupted">
        <Button size="xs">
          <Play /> Continue
        </Button>
      </Example>
      <Example title="Provider session expired">
        <Button size="xs">Reconnect</Button>
      </Example>
    </div>
  ),
};
