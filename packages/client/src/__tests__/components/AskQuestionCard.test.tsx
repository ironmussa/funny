import { describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen } from '@testing-library/react';

const presenceState = (() => ({ mounts: 0, unmounts: 0 }))();

mock.module('motion/react', async () => {
  const React = await import('react');
  const MotionDiv = React.forwardRef<
    HTMLDivElement,
    { children?: React.ReactNode; className?: string }
  >(({ children, className }, ref) => (
    <div ref={ref} className={className}>
      {children}
    </div>
  ));
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => {
      React.useEffect(() => {
        presenceState.mounts += 1;
        return () => {
          presenceState.unmounts += 1;
        };
      }, []);
      return <>{children}</>;
    },
    m: { div: MotionDiv },
    useReducedMotion: () => true,
  };
});

mock.module('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const actualComponentsToolCardsUtils = { ...(await import('@/components/tool-cards/utils')) };
mock.module('@/components/tool-cards/utils', () => {
  const actual = actualComponentsToolCardsUtils;
  return {
    ...actual,
    useCurrentProjectId: () => undefined,
    useCurrentProjectPath: () => undefined,
    useCurrentThreadProviderModel: () => ({ provider: undefined, model: undefined }),
  };
});

mock.module('@/hooks/use-dictation', () => ({
  useDictation: () => ({
    isRecording: false,
    isConnecting: false,
    start: vi.fn(),
    toggle: vi.fn(),
    stop: vi.fn(),
  }),
}));

mock.module('@/hooks/use-push-to-talk', () => ({ usePushToTalk: vi.fn() }));
mock.module('@/hooks/use-slash-skills', () => ({
  useSlashSkills: () => ({
    slashSkills: [],
    slashSkillsLoading: false,
    ensureSlashSkills: vi.fn(),
  }),
}));
mock.module('@/data/profile/hooks', () => ({ useProfile: () => undefined }));

// A stand-in for the Tiptap editor: a plain input whose handle records every
// programmatic `setContent`, which is what wiped a typed trailing space.
const editorState = { setContentCalls: [] as string[] };
mock.module('@/components/prompt-editor/PromptEditor', async () => {
  const React = await import('react');
  const PromptEditor = React.forwardRef<unknown, { onChange?: () => void; placeholder?: string }>(
    ({ onChange, placeholder }, ref) => {
      const inputRef = React.useRef<HTMLInputElement>(null);
      // Stable for the editor's life, like the real handle (`[editor]`).
      React.useImperativeHandle(
        ref,
        () => ({
          setContent: (content: string) => {
            editorState.setContentCalls.push(content);
            if (inputRef.current) inputRef.current.value = content;
          },
          getText: () => inputRef.current?.value ?? '',
          focus: () => inputRef.current?.focus(),
        }),
        [],
      );
      return (
        <input
          ref={inputRef}
          data-testid="prompt-editor"
          placeholder={placeholder}
          onChange={() => onChange?.()}
        />
      );
    },
  );
  return { PromptEditor };
});

// Imported after the mocks, which bun does not hoist.
const { AskQuestionCard } = await import('@/components/tool-cards/AskQuestionCard');

const parsed = {
  questions: [
    {
      question: 'Which database?',
      header: 'Database',
      options: [{ label: 'SQLite', description: 'Local database' }],
      multiSelect: false,
    },
  ],
};

describe('AskQuestionCard', () => {
  test('keeps AnimatePresence mounted when switching from raw output to the question', () => {
    presenceState.mounts = 0;
    presenceState.unmounts = 0;
    const { rerender, unmount } = render(
      <AskQuestionCard parsed={parsed} output="A free-form answer" />,
    );

    expect(screen.getByText('A free-form answer')).toBeInTheDocument();
    expect(presenceState.mounts).toBe(1);

    rerender(<AskQuestionCard parsed={parsed} />);

    expect(screen.getByText('Which database?')).toBeInTheDocument();
    expect(presenceState.mounts).toBe(1);
    expect(presenceState.unmounts).toBe(0);

    unmount();
    expect(presenceState.unmounts).toBe(1);
  });

  test('typing in the "Other" editor does not restore its saved text over what is typed', () => {
    editorState.setContentCalls = [];
    render(<AskQuestionCard parsed={parsed} onRespond={vi.fn()} />);

    fireEvent.click(screen.getByText('tools.other'));
    const editor = screen.getByTestId('prompt-editor') as HTMLInputElement;
    fireEvent.change(editor, { target: { value: 'two words' } });
    fireEvent.change(editor, { target: { value: 'two words ' } });

    expect(editorState.setContentCalls).toEqual([]);
    expect(editor.value).toBe('two words ');
  });

  test('a single-choice question offers radios and checks the option clicked', () => {
    render(<AskQuestionCard parsed={parsed} onRespond={vi.fn()} />);

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2); // SQLite + Other
    fireEvent.click(screen.getByText('SQLite'));

    expect(screen.getByTestId('ask-question-option-0-radio')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('ask-question-option-other-radio')).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  test('a multiple-choice question offers checkboxes that toggle independently', () => {
    const multi = {
      questions: [
        {
          question: 'Which features?',
          header: 'Features',
          options: [
            { label: 'Auth', description: '' },
            { label: 'Billing', description: '' },
          ],
          multiSelect: true,
        },
      ],
    };
    render(<AskQuestionCard parsed={multi} onRespond={vi.fn()} />);

    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    fireEvent.click(screen.getByText('Auth'));
    fireEvent.click(screen.getByText('Billing'));

    expect(screen.getByTestId('ask-question-option-0-checkbox')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('ask-question-option-1-checkbox')).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });
});
