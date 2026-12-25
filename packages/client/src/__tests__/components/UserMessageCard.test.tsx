import {
  describe,
  test,
  expect,
  vi,
  beforeEach,
  afterEach,
  mock,
  setDefaultTimeout,
} from 'bun:test';

import { mocked } from '@funny/test-kit';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { errAsync } from 'neverthrow';
import type { ReactNode } from 'react';

import { UserMessageCard } from '@/components/thread/UserMessageCard';
import { toast } from '@/components/ui/toast';
import { createDataLayer } from '@/data/data-layer';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { threadsApi } from '@/lib/api/threads';

import { mockT } from '../helpers/mock-i18n';
import { renderWithProviders } from '../helpers/render';

// The proof and pre-push run these files together under `bun test --parallel`; on a
// loaded machine a first render (cold module load) ran well past the 5 s default.
setDefaultTimeout(60_000);

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: mockT,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

mock.module('@/components/ui/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

mock.module('@/components/ui/dropdown-menu', () => {
  return {
    DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
    DropdownMenuContent: ({ children }: { children: ReactNode }) => (
      <div role="menu">{children}</div>
    ),
    DropdownMenuItem: ({
      children,
      onSelect,
      disabled,
      ...props
    }: {
      children: ReactNode;
      onSelect?: () => void;
      disabled?: boolean;
    }) => (
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={() => onSelect?.()}
        {...props}
      >
        {children}
      </button>
    ),
  };
});

const actualParseReferencedFiles = { ...(await import('@/lib/parse-referenced-files')) };
const parseReferencedFilesSpy = vi.fn(actualParseReferencedFiles.parseReferencedFiles);
mock.module('@/lib/parse-referenced-files', () => ({
  ...actualParseReferencedFiles,
  parseReferencedFiles: parseReferencedFilesSpy,
}));

describe('UserMessageCard', () => {
  test('parses the referenced files once while the text stays the same', () => {
    const content =
      '<referenced-files>\n<file path="src/utils.ts" />\n</referenced-files>\nReview @src/utils.ts';
    parseReferencedFilesSpy.mockClear();
    const { rerender } = renderWithProviders(<UserMessageCard content={content} />);
    expect(parseReferencedFilesSpy).toHaveBeenCalledTimes(1);

    // A streamed event re-renders the card with the same text. A second parse
    // returns a new file map, which re-renders the whole message body.
    rerender(<UserMessageCard content={content} timestamp="2026-01-01T00:00:00.000Z" />);
    expect(parseReferencedFilesSpy).toHaveBeenCalledTimes(1);
  });

  test('renders plain message text in a card surface', () => {
    renderWithProviders(<UserMessageCard content="Fix the login bug" data-testid="msg-1" />);

    const message = screen.getByTestId('msg-1');
    expect(message).toBeInTheDocument();
    expect(message).toHaveClass('bg-foreground', 'w-fit', 'rounded-2xl');
    // Right-aligned in an opaque band as wide as the conversation: stuck to the
    // top, no row shows beside the bubble.
    expect(screen.getByTestId('user-message-band')).toHaveClass('items-end', 'bg-background');
    expect(screen.getByTestId('user-message-band')).toContainElement(message);
    expect(screen.getByText('Fix the login bug')).toBeInTheDocument();
  });

  test('presents imported Claude commands without protocol tags', () => {
    renderWithProviders(
      <UserMessageCard content="<command-message>review</command-message><command-name>/review</command-name><command-args>src/main.ts</command-args>" />,
    );
    expect(screen.getByTestId('user-message-slash-command')).toHaveTextContent('review');
    expect(screen.getByText(/src\/main.ts/)).toBeInTheDocument();
    expect(screen.queryByText(/<command-name>/)).not.toBeInTheDocument();
  });

  test.each([
    {
      content: '<system-reminder>Follow repository instructions</system-reminder>',
      automatic: false,
    },
    { content: 'Follow repository instructions', automatic: true },
  ])('folds automatic context while keeping its contents available: $automatic', (props) => {
    const onClick = vi.fn();
    renderWithProviders(<UserMessageCard {...props} onClick={onClick} />);
    const summary = screen.getByText('Claude Code · Automatic context');
    const details = summary.closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(details).toHaveTextContent('Follow repository instructions');
    fireEvent.click(summary);
    expect(details).toHaveAttribute('open');
    expect(onClick).not.toHaveBeenCalled();
  });

  test('strips referenced-files XML and shows unmentioned attachments as chips', () => {
    const content =
      '<referenced-files>\n<file path="src/utils.ts" />\n</referenced-files>\nReview this';

    renderWithProviders(<UserMessageCard content={content} data-testid="msg-2" />);

    expect(screen.getByText('Review this')).toBeInTheDocument();
    expect(screen.getByTestId('user-message-attached-files')).toBeInTheDocument();
    expect(screen.getByText('utils.ts')).toBeInTheDocument();
  });

  test('renders slash commands and @path mentions inline', () => {
    const content =
      '<referenced-files>\n<file path="src/a.ts" />\n</referenced-files>\nUse @src/a.ts with /review';

    renderWithProviders(<UserMessageCard content={content} data-testid="msg-3" />);

    expect(screen.getByTestId('user-message-slash-command')).toHaveTextContent('review');
    expect(screen.getAllByText('a.ts').length).toBeGreaterThan(0);
  });

  test('renders referenced file chips without native browser tooltips', () => {
    const content =
      '<referenced-files>\n<file path="src/modules/storyproducer/components/RelayClipPlayer.tsx" />\n</referenced-files>\nUse @src/modules/storyproducer/components/RelayClipPlayer.tsx';

    renderWithProviders(<UserMessageCard content={content} data-testid="msg-file-tooltip" />);

    expect(screen.getByTestId('file-chip')).not.toHaveAttribute('title');
  });

  test('renders leading exclamation commands as command-line chips', () => {
    renderWithProviders(
      <UserMessageCard content={'! bun test --filter auth\nReview output'} data-testid="msg-cmd" />,
    );

    const commandChip = screen.getByTestId('user-message-command-line');
    expect(commandChip).toHaveTextContent('>');
    expect(commandChip).toHaveTextContent('bun test --filter auth');
    expect(commandChip).not.toHaveAttribute('title');
    expect(screen.getByText(/Review output/)).toBeInTheDocument();
  });

  test('does not render inline punctuation exclamation as a command chip', () => {
    renderWithProviders(<UserMessageCard content="Careful! run tests" data-testid="msg-bang" />);

    expect(screen.queryByTestId('user-message-command-line')).not.toBeInTheDocument();
    expect(screen.getByText('Careful! run tests')).toBeInTheDocument();
  });

  test('renders URLs as theme-aware links', () => {
    const url = 'https://example.com/path';
    renderWithProviders(<UserMessageCard content={`Check ${url} please`} data-testid="msg-url" />);

    const link = screen.getByRole('link', { name: url });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.className).toContain('text-background/70');
    expect(link.className).not.toContain('text-sky');
  });

  test('renders a URL to a funny thread as a chip with its title', () => {
    replaceDataLayer(createDataLayer({ userId: null }));
    seedProjectThreads({ p1: [buildThread({ id: 't1', title: 'Fix the graph' })] });
    const url = `${window.location.origin}/projects/p1/threads/t1`;
    renderWithProviders(<UserMessageCard content={`See ${url}.`} data-testid="msg-thread" />);

    const chip = screen.getByTestId('message-thread-link-t1');
    expect(chip).toHaveTextContent('Fix the graph');
    expect(chip).toHaveAttribute('href', '/threads?thread=t1');
    expect(chip).not.toHaveAttribute('target');
    expect(screen.queryByRole('link', { name: url })).not.toBeInTheDocument();
  });

  test('a thread URL whose thread cannot be read stays a plain link', async () => {
    replaceDataLayer(createDataLayer({ userId: null }));
    const getThread = vi
      .spyOn(threadsApi, 'getThread')
      .mockReturnValue(errAsync({ type: 'NOT_FOUND', message: 'Thread not found' }));
    const url = `${window.location.origin}/threads?thread=gone`;
    renderWithProviders(<UserMessageCard content={`See ${url}`} data-testid="msg-thread-gone" />);

    const link = await screen.findByRole('link', { name: url });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByTestId('message-thread-link-gone')).not.toBeInTheDocument();
    getThread.mockRestore();
  });

  test('renders Linear issue URLs as parsed issue badges', () => {
    const url = 'https://linear.app/goliiive-v3/issue/GOL-733/example';
    renderWithProviders(
      <UserMessageCard content={`/fix-linear ${url}`} data-testid="msg-linear-url" />,
    );

    expect(screen.getByTestId('user-message-slash-command')).toHaveTextContent('fix-linear');
    expect(screen.getByTestId('user-message-slash-command')).toHaveClass('h-5');
    expect(screen.getByTestId('user-message-linear-issue')).toHaveTextContent('GOL-733');
    expect(screen.getByTestId('user-message-linear-issue')).toHaveClass('h-5');
    expect(screen.getByTestId('user-message-linear-issue')).toHaveClass('text-background/70');
    expect(screen.queryByRole('link', { name: url })).not.toBeInTheDocument();
  });

  test('renders GitHub pull request URLs as parsed PR badges inline', () => {
    const url = 'https://github.com/goliiive/goliiive-v2/pull/86';
    renderWithProviders(
      <UserMessageCard
        content={`puedes revisar este PR ${url} pero eta contra QA`}
        data-testid="msg-github-pr-url"
      />,
    );

    const prBadge = screen.getByTestId('user-message-github-pr');
    expect(prBadge).toHaveTextContent('#86');
    expect(prBadge).toHaveAttribute('href', url);
    // The PR chip of everywhere else, in the colors of the inverted card.
    expect(prBadge.closest('[data-slot="badge"]')).toHaveClass('h-chip', 'bg-background/20');
    expect(screen.queryByRole('link', { name: url })).not.toBeInTheDocument();
    expect(screen.getByText(/puedes revisar este PR/)).toBeInTheDocument();
    expect(screen.getByText(/pero eta contra QA/)).toBeInTheDocument();
  });

  test('renders GitHub issue URLs as parsed issue chips inline', () => {
    const url = 'https://github.com/67Bits/DVB-10-26/issues/7';
    renderWithProviders(
      <UserMessageCard
        content={`Implementa el issue ${url} (P2, enhancement).`}
        data-testid="msg-github-issue-url"
      />,
    );

    const issueChip = screen.getByTestId('user-message-github-issue');
    expect(issueChip).toHaveTextContent('#7');
    expect(issueChip).toHaveAttribute('href', url);
    expect(issueChip.closest('[data-slot="badge"]')).toHaveClass('h-chip', 'bg-background/20');
    // The state green does not read on the inverted card.
    expect(issueChip).toHaveClass('text-background/70');
    expect(issueChip.querySelector('.text-status-success')).toBeNull();
    expect(screen.queryByRole('link', { name: url })).not.toBeInTheDocument();
    expect(screen.getByText(/Implementa el issue/)).toBeInTheDocument();
  });

  test('renders @@project and serialized project mentions as project chips inline', () => {
    const projectPath = '/home/argenisleon/Documents/Link to ARGENIS.RDC/Github/DVB-10-26';
    seedProjects([buildProject({ id: 'p-gz', name: 'GZ-10-26', path: projectPath })]);

    renderWithProviders(
      <UserMessageCard
        content={`Abre un hilo en GZ-10-26 (${projectPath}) y revisa @@GZ-10-26.`}
        data-testid="msg-project-mention"
      />,
    );

    const chips = screen.getAllByTestId('user-message-project');
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent('GZ-10-26');
    expect(chips[1]).toHaveTextContent('GZ-10-26');
  });

  test('renders model and permission badges', () => {
    const timestampIso = new Date().toISOString();

    renderWithProviders(
      <UserMessageCard
        content="hello"
        model="sonnet-4.6"
        permissionMode="autoEdit"
        effort="high"
        timestamp={timestampIso}
        data-testid="msg-4"
      />,
    );

    expect(screen.getByText(/sonnet-4.6/)).toBeInTheDocument();
    expect(screen.getByText('prompt.autoEdit')).toBeInTheDocument();
    expect(screen.getByText(/High/)).toBeInTheDocument();
    const timestamp = screen.getByText('time.now');
    expect(timestamp).toBeInTheDocument();
    expect(timestamp).toHaveClass('thread-timestamp');
    expect(screen.getByTestId('msg-4').className).not.toContain('grid-cols-[minmax(0,1fr)_auto]');
    const footer = screen.getByTestId('user-message-footer');
    expect(timestamp.parentElement).toBe(footer);
    expect(footer).toContainElement(screen.getByText('prompt.autoEdit'));
    expect(screen.getByTestId('msg-4')).not.toContainElement(footer);
  });

  test('places actions and timestamp in a footer below the card', () => {
    const timestampIso = new Date().toISOString();

    renderWithProviders(
      <UserMessageCard
        content="branch me"
        timestamp={timestampIso}
        onFork={vi.fn()}
        data-testid="msg-actions-layout"
      />,
    );

    const actionsButton = screen.getByTestId('user-message-actions-menu-msg-actions-layout');
    const timestamp = screen.getByText('time.now');
    const footer = screen.getByTestId('user-message-footer');

    expect(footer).toContainElement(actionsButton);
    expect(footer).toContainElement(timestamp);
    expect(footer.className).toContain('justify-end');
    // The footer reserves its own height so it never covers the next item (e.g. a tool card).
    expect(footer.className).not.toContain('absolute');
    expect(screen.getByTestId('msg-actions-layout')).not.toContainElement(footer);
    expect(screen.getByTestId('msg-actions-layout').className).not.toContain(
      'grid-cols-[minmax(0,1fr)_auto]',
    );
  });

  test('a floating copy takes no footer space until hovered, focused or its menu opens', () => {
    renderWithProviders(
      <UserMessageCard
        content="floating"
        timestamp={new Date().toISOString()}
        onFork={vi.fn()}
        collapsedFooter
        data-testid="msg-floating"
      />,
    );

    const footer = screen.getByTestId('user-message-footer');
    expect(footer).toHaveClass(
      'hidden',
      'group-hover:flex',
      'group-focus-within:flex',
      'group-has-[[data-state=open]]:flex',
    );
    expect(footer).not.toHaveClass('flex');
  });

  test('an inline card keeps its footer height reserved', () => {
    renderWithProviders(
      <UserMessageCard
        content="inline"
        timestamp={new Date().toISOString()}
        data-testid="msg-in"
      />,
    );

    expect(screen.getByTestId('user-message-footer')).toHaveClass('flex');
    expect(screen.getByTestId('user-message-footer')).not.toHaveClass('hidden');
  });

  test('supports keyboard activation when the card is clickable', () => {
    const onClick = vi.fn();

    renderWithProviders(
      <UserMessageCard content="open me" onClick={onClick} data-testid="msg-keyboard" />,
    );

    const card = screen.getByTestId('msg-keyboard');
    expect(card).toHaveAttribute('role', 'button');
    expect(card).toHaveAttribute('tabindex', '0');
    expect(card).not.toHaveClass('outline-hidden');

    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: ' ' });

    expect(onClick).toHaveBeenCalledTimes(2);
  });

  test('shows a referenced image from its URL, in the card and the lightbox', () => {
    const onImageClick = vi.fn();
    const url = '/api/threads/t1/messages/m1/images/0?v=abc';
    renderWithProviders(
      <UserMessageCard
        content="review screenshot"
        images={[
          { type: 'image', source: { type: 'url', media_type: 'image/png', url, base64Length: 8 } },
        ]}
        onImageClick={onImageClick}
        data-testid="msg-image-ref"
      />,
    );

    expect(screen.getByAltText('Attachment 1')).toHaveAttribute('src', url);
    fireEvent.click(screen.getByRole('button', { name: 'Open Attachment 1' }));
    expect(onImageClick).toHaveBeenCalledWith([{ src: url, alt: 'Attachment 1' }], 0);
  });

  test('renders image attachments as clickable buttons', () => {
    const onImageClick = vi.fn();

    renderWithProviders(
      <UserMessageCard
        content="review screenshot"
        images={[
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZQ==' } },
        ]}
        onImageClick={onImageClick}
        data-testid="msg-image"
      />,
    );

    // Above the bubble, not in it.
    expect(screen.getByTestId('msg-image')).not.toContainElement(
      screen.getByTestId('user-message-images'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Attachment 1' }));

    expect(onImageClick).toHaveBeenCalledWith(
      [{ src: 'data:image/png;base64,ZmFrZQ==', alt: 'Attachment 1' }],
      0,
    );
  });

  test('invokes fork handler from the actions menu', () => {
    const onFork = vi.fn();

    renderWithProviders(
      <UserMessageCard content="branch me" onFork={onFork} data-testid="msg-5" />,
    );

    fireEvent.click(screen.getByTestId('user-message-actions-menu-msg-5'));
    fireEvent.click(screen.getByTestId('user-message-fork-msg-5'));

    expect(onFork).toHaveBeenCalledTimes(1);
  });

  test('copies the visible message content from the external copy button', async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    renderWithProviders(
      <UserMessageCard
        content={
          '<referenced-files>\n<file path="src/utils.ts" />\n</referenced-files>\nCopy this text'
        }
        onFork={vi.fn()}
        data-testid="msg-copy"
      />,
    );

    const copyButton = screen.getByTestId('user-message-copy-content-msg-copy');

    expect(copyButton).toHaveAttribute('aria-label', 'Copy content');
    expect(copyButton).not.toHaveAttribute('role', 'menuitem');
    expect(screen.getByTestId('user-message-footer')).toContainElement(copyButton);

    await act(async () => {
      fireEvent.click(copyButton);
    });

    expect(copyButton.querySelector('.lucide-check')).toHaveClass('text-status-success');
    expect(writeText).toHaveBeenCalledWith('Copy this text');
    expect(mocked(toast.success)).toHaveBeenCalledWith('Copied');
    await waitFor(() => expect(copyButton).toHaveAccessibleName('Copy content'), { timeout: 3000 });
    expect(copyButton.querySelector('.lucide-copy')).toBeInTheDocument();
  });

  test('disables rewind actions when rewindDisabled is true', () => {
    renderWithProviders(
      <UserMessageCard
        content="rewind"
        onRewind={vi.fn()}
        rewindDisabled
        rewindDisabledReason="Not supported"
        data-testid="msg-6"
      />,
    );

    fireEvent.click(screen.getByTestId('user-message-actions-menu-msg-6'));

    expect(screen.getByTestId('user-message-rewind-msg-6')).toHaveAttribute('disabled');
  });

  describe('long content collapse', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollHeight',
    );

    const originalResizeObserver = globalThis.ResizeObserver;
    const observed = { count: 0 };

    // The message measures itself when the browser lays it out: here, at once.
    class ImmediateResizeObserver {
      constructor(private readonly notify: () => void) {}
      observe() {
        observed.count += 1;
        act(() => this.notify());
      }
      unobserve() {}
      disconnect() {}
    }

    beforeEach(() => {
      observed.count = 0;
      Object.assign(globalThis, { ResizeObserver: ImmediateResizeObserver });
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get() {
          return 200;
        },
      });
    });

    afterEach(() => {
      Object.assign(globalThis, { ResizeObserver: originalResizeObserver });
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollHeight', originalDescriptor);
      }
    });

    // Regression: every user message read its height at mount, which made the
    // browser lay out the ones it skips offscreen (1.8 s on a long thread).
    test('does not read the height at mount, only when laid out', () => {
      const reads = { count: 0 };
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
        configurable: true,
        get() {
          reads.count += 1;
          return 200;
        },
      });
      Object.assign(globalThis, {
        ResizeObserver: class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      });

      renderWithProviders(<UserMessageCard content={'line\n'.repeat(20)} data-testid="msg-9" />);

      expect(reads.count).toBe(0);
      expect(screen.queryByText('Show more')).toBeNull();
    });

    test('shows expand control for overflowing messages', () => {
      renderWithProviders(<UserMessageCard content={'line\n'.repeat(20)} data-testid="msg-7" />);

      expect(screen.getByText('Show more')).toBeInTheDocument();
    });

    test('uses the collapsed height before overflow measurement can repaint', () => {
      renderWithProviders(<UserMessageCard content={'line\n'.repeat(20)} data-testid="msg-8" />);

      const content = screen.getByTestId('msg-8').querySelector('pre');
      expect(content).toHaveClass('max-h-12', 'overflow-hidden');
    });
  });
});
