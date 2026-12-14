import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn } from 'storybook/test';

import { DictationButton, SendOrStopButton } from '@/components/prompt-input/PromptToolbarButtons';
import { TooltipProvider } from '@/components/ui/tooltip';

/**
 * The prompt toolbar's dictation button in its three states. The spinner shown
 * while a recording is transcribed has the size of the mic it replaces and
 * turns around its own center (issue #597); the button keeps its size.
 */
const meta = {
  title: 'Prompt Input/DictationButton',
  component: DictationButton,
  parameters: { layout: 'centered' },
  decorators: [
    (Story) => (
      <TooltipProvider>
        <Story />
      </TooltipProvider>
    ),
  ],
  args: {
    isRecording: false,
    isTranscribing: false,
    loading: false,
    onToggleRecording: fn(),
  },
} satisfies Meta<typeof DictationButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {};

export const Recording: Story = {
  args: { isRecording: true },
};

export const Transcribing: Story = {
  args: { isTranscribing: true },
};

/** The three states side by side, with the send button idle and loading. */
export const AllStates: Story = {
  render: (args) => (
    <div className="flex items-center gap-2">
      <DictationButton {...args} isRecording={false} isTranscribing={false} />
      <DictationButton {...args} isRecording isTranscribing={false} />
      <DictationButton {...args} isRecording={false} isTranscribing />
      <SendOrStopButton showStop={false} loading={false} queueLabel={false} onSend={fn()} />
      <SendOrStopButton showStop={false} loading queueLabel={false} onSend={fn()} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const buttons = Array.from(canvasElement.querySelectorAll('button'));
    const sizes = new Set(buttons.map((b) => `${b.offsetWidth}x${b.offsetHeight}`));
    await expect(sizes.size).toBe(1);
    // Computed sizes: the bounding box of an svg grows while it turns.
    for (const spinner of canvasElement.querySelectorAll<HTMLElement>('[data-slot="spinner"]')) {
      const svg = getComputedStyle(spinner.querySelector('svg')!);
      const box = getComputedStyle(spinner);
      await expect(svg.width).toBe(box.width);
      await expect(svg.height).toBe(box.height);
    }
  },
};
