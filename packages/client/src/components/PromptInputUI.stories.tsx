import type { QueuedMessage } from '@funny/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Send, Mic } from 'lucide-react';
import { type ComponentProps, useRef, useState, useCallback, useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fn } from 'storybook/test';

import type { PromptEditorHandle } from '@/components/prompt-editor/PromptEditor';
import { PromptEditor } from '@/components/prompt-editor/PromptEditor';
import { PromptInputUI } from '@/components/PromptInputUI';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { buildThread } from '@/data/threads/testing';

const defaultModes = [
  { value: 'ask', label: 'Ask' },
  { value: 'plan', label: 'Plan' },
  { value: 'autoEdit', label: 'Auto-edit' },
  { value: 'confirmEdit', label: 'Ask before edits' },
];

const defaultModelGroups = [
  {
    provider: 'anthropic',
    providerLabel: 'Anthropic',
    models: [
      { value: 'anthropic:claude-sonnet-4-20250514', label: 'Sonnet 4' },
      { value: 'anthropic:claude-opus-4-20250514', label: 'Opus 4' },
      { value: 'anthropic:claude-haiku-3-5-20241022', label: 'Haiku 3.5' },
    ],
  },
  {
    provider: 'openai',
    providerLabel: 'OpenAI',
    models: [
      { value: 'openai:gpt-4o', label: 'GPT-4o' },
      { value: 'openai:o3', label: 'o3' },
    ],
  },
];

/* ------------------------------------------------------------------ */
/*  Meta                                                               */
/* ------------------------------------------------------------------ */

const QUEUE_CONTROLS = {
  edit: fn(),
  remove: fn(),
  reorder: fn(),
  sendNow: fn(),
  setPaused: fn(),
  clear: fn(),
};

const meta: Meta<typeof PromptInputUI> = {
  title: 'Components/PromptInput',
  component: PromptInputUI,
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  args: {
    onSubmit: fn(),
    onStop: fn(),
    loading: false,
    running: false,
    unifiedModel: 'anthropic:claude-sonnet-4-20250514',
    onUnifiedModelChange: fn(),
    modelGroups: defaultModelGroups,
    mode: 'autoEdit',
    onModeChange: fn(),
    modes: defaultModes,
  },
  decorators: [
    (Story) => (
      <MemoryRouter>
        <div className="mx-auto max-w-3xl">
          <Story />
        </div>
      </MemoryRouter>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof meta>;

/* ------------------------------------------------------------------ */
/*  Stories                                                            */
/* ------------------------------------------------------------------ */

/** Default idle state for a new thread. */
export const Default: Story = {
  args: {
    isNewThread: true,
    placeholder: 'Describe a task...',
  },
};

/** Follow-up prompt on an existing thread. */
export const FollowUp: Story = {
  args: {
    isNewThread: false,
    followUpSelectedBranch: 'main',
    onFollowUpSelectedBranchChange: fn(),
    activeThread: buildThread({
      id: 'thread-1',
      mode: 'worktree',
      branch: 'feature/dark-mode',
      baseBranch: 'main',
      worktreePath: '/home/user/projects/my-app-worktrees/feature-dark-mode',
    }),
  },
};

/** Agent is running — shows the stop button when editor is empty. */
export const Running: Story = {
  args: {
    running: true,
    followUpMode: 'queue',
  },
};

/** Agent is running and a message stops it. */
export const RunningInterrupt: Story = {
  args: { running: true, followUpMode: 'interrupt' },
};

/** Agent is running and a message redirects it. */
export const RunningSteer: Story = {
  args: { running: true, followUpMode: 'steer' },
};

/** Submit button in loading state. */
export const Loading: Story = {
  args: {
    loading: true,
  },
};

/** New thread with worktree toggle visible. */
export const NewThreadWithBranches: Story = {
  args: {
    isNewThread: true,
    selectedBranch: 'main',
    createWorktree: false,
    onCreateWorktreeChange: fn(),
  },
};

/** New thread with worktree enabled. */
export const WorktreeMode: Story = {
  args: {
    isNewThread: true,
    selectedBranch: 'main',
    createWorktree: true,
    onCreateWorktreeChange: fn(),
  },
};

/** With queued messages. */
export const WithQueue: Story = {
  args: {
    running: true,
    followUpMode: 'queue',
    queuedMessages: [
      {
        id: 'q1',
        threadId: 't1',
        content: 'Add error handling to the API endpoints',
        sortOrder: 0,
        createdAt: '2026-03-13T10:00:00Z',
      },
      {
        id: 'q2',
        threadId: 't1',
        content: 'Write tests for the new auth middleware',
        sortOrder: 1,
        createdAt: '2026-03-13T10:01:00Z',
      },
      {
        id: 'q3',
        threadId: 't1',
        content: 'Update the README with setup instructions',
        sortOrder: 2,
        createdAt: '2026-03-13T10:02:00Z',
      },
    ],
    queueControls: QUEUE_CONTROLS,
  },
};

const LONG_QUEUE: QueuedMessage[] = [
  {
    content:
      'I looked at the **CI failures** of PR #8 and pushed a fix (`f672538`):\n\n- **serve push** (12 failures): they were there before, see [the run](https://example.com).\n- **format/blame**: I cannot reproduce it.\n\n```bash\nbun test --isolate src/blame.test.ts\n```\n\n1. Merge the base\n2. Push the branch again',
  },
  { content: 'Runs of PR #812 ended: **2 failed**, see `ci.yml`', origin: 'wake' as const },
  { content: '## Report\n\n- [x] merged\n- [ ] deployed', origin: 'factory' as const },
  { content: 'Please check [the plan](https://example.com) again', origin: 'thread' as const },
  { content: 'Look at this capture and tell me what is wrong with it', imageCount: 2 },
  { content: 'Then update the docs' },
  { content: 'And write the changelog' },
  { content: 'Last: open the pull request' },
].map((message, index) => ({
  id: `q${index + 1}`,
  threadId: 't1',
  sortOrder: index,
  createdAt: '2026-03-13T10:00:00Z',
  ...message,
}));

/** A long queue: the list scrolls after five messages. */
export const WithLongQueue: Story = {
  args: {
    running: true,
    followUpMode: 'queue',
    queuedMessages: LONG_QUEUE,
    queueControls: QUEUE_CONTROLS,
  },
};

/** The owner paused the queue: the agent can be talked to while its messages wait. */
export const WithPausedQueue: Story = {
  args: {
    queuedMessages: LONG_QUEUE.slice(0, 3),
    queuePaused: true,
    queueControls: QUEUE_CONTROLS,
  },
};

/** With dictation button visible (static, idle). */
export const WithDictation: Story = {
  args: {
    hasDictation: true,
    isRecording: false,
    isTranscribing: false,
    onToggleRecording: fn(),
    onStopRecording: fn(),
  },
};

/** Dictation actively recording (static). */
export const DictationRecording: Story = {
  args: {
    hasDictation: true,
    isRecording: true,
    isTranscribing: false,
    onToggleRecording: fn(),
    onStopRecording: fn(),
  },
};

function DictationPushToTalkStory(args: ComponentProps<typeof PromptInputUI>) {
  const [isRecording, setIsRecording] = useState(false);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.altKey && !isRecording) {
        setIsRecording(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (isRecording && (e.key === 'Control' || e.key === 'Alt')) {
        setTimeout(() => setIsRecording(false), 500);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [isRecording]);

  return (
    <div className="space-y-3">
      <div className="border-border/40 bg-muted/30 text-muted-foreground rounded-md border px-3 py-2 text-xs">
        Hold <kbd className="bg-background rounded border px-1 py-0.5 font-mono">Ctrl</kbd> +{' '}
        <kbd className="bg-background rounded border px-1 py-0.5 font-mono">Alt</kbd> to simulate
        recording. Release to stop.
        <span className="ml-2 font-semibold">
          Status: {isRecording ? '🔴 Recording' : '⚪ Idle'}
        </span>
      </div>
      <PromptInputUI
        {...args}
        hasDictation
        isRecording={isRecording}
        isTranscribing={false}
        onToggleRecording={() => setIsRecording((r) => !r)}
        onStopRecording={() => setIsRecording(false)}
      />
    </div>
  );
}

/** Interactive push-to-talk: hold Ctrl+Alt to record, release to stop. */
export const DictationPushToTalk: StoryObj<typeof PromptInputUI> = {
  name: 'Dictation (Push-to-Talk)',
  render: (args) => <DictationPushToTalkStory {...args} />,
  args: {
    onSubmit: fn(),
    onStop: fn(),
    loading: false,
    running: false,
    unifiedModel: 'anthropic:claude-sonnet-4-20250514',
    onUnifiedModelChange: fn(),
    modelGroups: defaultModelGroups,
    mode: 'autoEdit',
    onModeChange: fn(),
    modes: defaultModes,
    isNewThread: true,
    placeholder: 'Describe a task...',
  },
};

/** With backlog toggle visible. */
export const WithBacklog: Story = {
  args: {
    isNewThread: true,
    showBacklog: true,
    sendToBacklog: false,
    onSendToBacklogChange: fn(),
    selectedBranch: 'main',
  },
};

/** With remote launcher (shows local/remote runtime selector). */
export const WithLauncher: Story = {
  args: {
    isNewThread: true,
    runtimeModes: [
      { value: 'local', label: 'Local' },
      { value: 'remote', label: 'Remote' },
    ],
    runtime: 'local',
    onRuntimeChange: fn(),
    selectedBranch: 'main',
  },
};

/* ------------------------------------------------------------------ */
/*  Minimal — PromptEditor with mic + send only                        */
/* ------------------------------------------------------------------ */

function MinimalStory() {
  const editorRef = useRef<PromptEditorHandle>(null);
  const [hasContent, setHasContent] = useState(false);
  const [submitted, setSubmitted] = useState<string | null>(null);

  const trackEditorContent = useCallback(() => {
    const text = (editorRef.current?.getText() ?? '').trim();
    setHasContent(text.length > 0);
  }, []);

  const handleSubmit = useCallback(() => {
    const text = (editorRef.current?.getText() ?? '').trim();
    if (!text) return;
    setSubmitted(text);
    editorRef.current?.clear();
    setHasContent(false);
  }, []);

  return (
    <div className="mx-auto max-w-lg space-y-3">
      <p className="text-muted-foreground text-xs">
        Minimal variant used inside tool cards (Plan, AskQuestion). Only mic + send buttons.
      </p>

      <div className="border-border/40 bg-background/50 focus-ring-within rounded-md border">
        <div className="px-2.5 py-1.5">
          <PromptEditor
            ref={editorRef}
            placeholder="Type instructions or feedback..."
            onSubmit={handleSubmit}
            onChange={trackEditorContent}
            className="max-h-[120px] min-h-[40px] overflow-y-auto text-sm"
          />
        </div>
        <div className="border-border/20 flex items-center justify-end gap-1 border-t px-1.5 py-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button data-testid="minimal-dictate" variant="muted" size="icon-sm" tabIndex={-1}>
                <Mic className="icon-xs" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Start dictation</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                data-testid="minimal-send"
                onClick={handleSubmit}
                variant={hasContent ? 'ghost-primary' : 'muted'}
                size="icon-sm"
                tabIndex={-1}
                disabled={!hasContent}
              >
                <Send className="icon-xs" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Send</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {submitted && (
        <div className="border-border/40 bg-muted/30 rounded-md border p-3">
          <div className="text-muted-foreground mb-1 text-xs font-semibold uppercase">
            Submitted
          </div>
          <pre className="text-foreground text-xs whitespace-pre-wrap">{submitted}</pre>
        </div>
      )}
    </div>
  );
}

/** Minimal editor with just mic and send buttons (used in tool cards like Plan, AskQuestion). */
export const Minimal: StoryObj = {
  name: 'Minimal (Mic + Send)',
  render: () => <MinimalStory />,
};
