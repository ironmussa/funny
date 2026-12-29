import type { Meta, StoryObj } from '@storybook/react-vite';
import { Search, Settings, SquarePen } from 'lucide-react';

import { MobileHeader } from '@/components/mobile/MobileHeader';
import { Button } from '@/components/ui/button';

const meta = {
  title: 'Mobile/MobileHeader',
  component: MobileHeader,
  decorators: [
    (Story) => (
      <div className="bg-background w-90 border">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof MobileHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TitleOnly: Story = { args: { title: 'funny' } };

export const WithBack: Story = { args: { title: 'New thread', onBack: () => {} } };

export const LongTitleWithActions: Story = {
  args: {
    title: 'a-project-with-a-very-long-name',
    onBack: () => {},
    actions: [Search, SquarePen, Settings].map((Icon, index) => (
      <Button key={index} variant="ghost" size="icon-touch" aria-label="Action">
        <Icon />
      </Button>
    )),
  },
};
