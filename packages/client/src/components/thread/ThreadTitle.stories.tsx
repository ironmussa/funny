import type { Meta, StoryObj } from '@storybook/react-vite';

import { ThreadTitle } from '@/components/thread/ThreadTitle';
import { Button } from '@/components/ui/button';
import { toast, Toaster } from '@/components/ui/toast';

const TITLES = [
  'fix the login form when the session has ended and the user comes back to the page',
  '/improve-from-telemetry',
  '/fix-linear https://linear.app/acme/issue/GOL-728/catalog before the release',
  'review https://github.com/acme/app/pull/84 against staging',
  '! bun run build --filter client',
  '<referenced-files>\n<file path="docs/a.csv" />\n</referenced-files>\n\nimport this table',
];

const VARIANTS = ['row', 'card', 'header', 'inline', 'popover', 'toast'] as const;

const meta = {
  title: 'Thread/ThreadTitle',
  component: ThreadTitle,
  args: { thread: { title: TITLES[0] } },
} satisfies Meta<typeof ThreadTitle>;

export default meta;

/** Every kind of title in every place a title is shown. */
export const Variants: StoryObj<typeof meta> = {
  render: () => (
    <div className="grid grid-cols-2 gap-6 text-sm">
      {VARIANTS.map((variant) => (
        <div key={variant} className="flex w-80 min-w-0 flex-col gap-2">
          <div className="text-muted-foreground text-xs">{variant}</div>
          {TITLES.map((title) => (
            <div key={title} className="flex min-w-0 items-center gap-1.5">
              <ThreadTitle thread={{ title, projectId: 'p1' }} variant={variant} />
            </div>
          ))}
        </div>
      ))}
    </div>
  ),
};

/** The toast of a thread that finished. */
export const InToast: StoryObj<typeof meta> = {
  render: () => (
    <>
      <Button
        data-testid="show-toasts"
        onClick={() => {
          for (const title of [TITLES[0], TITLES[2], TITLES[1]]) {
            toast.success(<ThreadTitle thread={{ title }} variant="toast" />, {
              description: 'Completed · funny\nEverything is committed and checked.',
              action: { label: 'View', onClick: () => {} },
              duration: Infinity,
            });
          }
        }}
      >
        Show
      </Button>
      <Toaster />
    </>
  ),
};
