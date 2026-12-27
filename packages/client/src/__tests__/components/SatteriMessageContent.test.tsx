import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';
import { MemoryRouter, useLocation } from 'react-router-dom';

const markdown = (() => ({
  renderMarkdownToSafeHtml: vi.fn(),
  renderReadyMarkdownToSafeHtml: vi.fn(),
}))();

mock.module('@/lib/satteri-markdown', () => markdown);

import { SatteriMessageContent } from '@/components/thread/SatteriMessageContent';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createDataLayer } from '@/data/data-layer';
import { buildProject, seedProjects } from '@/data/projects/testing';
import { replaceDataLayer } from '@/data/runtime';
import { buildThread, seedProjectThreads } from '@/data/threads/testing';
import { gitApi } from '@/lib/api/git';
import { githubApi } from '@/lib/api/github';
import { threadsApi } from '@/lib/api/threads';
import { useGitHubItemViewerStore } from '@/stores/github-item-viewer-store';
import { useMediaPreviewStore } from '@/stores/media-preview-store';
import { useProjectStore } from '@/stores/project-store';
import { ThreadProvider } from '@/stores/thread-context';

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{`${pathname}${search}`}</output>;
}

describe('SatteriMessageContent', () => {
  beforeEach(() => {
    markdown.renderMarkdownToSafeHtml.mockReset();
    markdown.renderReadyMarkdownToSafeHtml.mockReset();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  test('renders available markdown on the first commit without reverting to plain text', () => {
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue('<h2>Ready</h2>');

    const { container, rerender } = render(<SatteriMessageContent content="## Ready" />);

    expect(screen.getByRole('heading', { name: 'Ready' })).toBeInTheDocument();
    expect(container.querySelector('[data-satteri-pending]')).toBeNull();
    expect(markdown.renderMarkdownToSafeHtml).not.toHaveBeenCalled();

    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue('<h2>Updated</h2>');
    rerender(<SatteriMessageContent content="## Updated" />);
    expect(screen.getByRole('heading', { name: 'Updated' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ready' })).toBeNull();
    expect(container.querySelector('[data-satteri-pending]')).toBeNull();
  });

  // The scale itself equals the message text (settings-store.test.ts).
  test("a code block uses the chat's code scale", () => {
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<pre><code class="language-text">1. La puerta</code></pre>',
    );
    const { container } = render(<SatteriMessageContent content={'```text\n1. La puerta\n```'} />);
    for (const el of [container.querySelector('pre'), container.querySelector('pre code')]) {
      expect(el?.classList.contains('text-[length:var(--code-font-size)]')).toBe(true);
      expect(el?.classList.contains('text-sm')).toBe(false);
    }
  });

  test("resolves relative links against the given basePath (a previewed file's folder)", () => {
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<p><a href="fresh-worktree.md">fresh-worktree</a></p>',
    );

    render(<SatteriMessageContent content="[[fresh-worktree]]" basePath="/home/u/memory" />);

    const link = screen.getByRole('link', { name: 'fresh-worktree' });
    expect(link).toHaveAttribute('data-satteri-file-path', '/home/u/memory/fresh-worktree.md');
    expect(link).toHaveAttribute('title', expect.stringMatching(/^Open in /));
  });

  test('a click on a file link opens it in the preview popup, without the line suffix', async () => {
    useMediaPreviewStore.getState().close();
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<p><a href="/home/u/shot.png:12">shot.png</a></p>',
    );

    render(<SatteriMessageContent content="[shot.png](/home/u/shot.png:12)" />);

    const link = screen.getByRole('link', { name: 'shot.png' });
    const notPrevented = fireEvent.click(link);

    expect(notPrevented).toBe(false);
    await waitFor(() => expect(useMediaPreviewStore.getState().filePath).toBe('/home/u/shot.png'));
    useMediaPreviewStore.getState().close();
  });

  // A path the agent wrote as text (not a Markdown link) used to stay plain text.
  test('a file path written as plain text opens in the preview popup', async () => {
    useMediaPreviewStore.getState().close();
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<p>Aquí tienes el PDF: <strong>/tmp/funny-u1/informe.pdf</strong>. Ver <code>src/a.ts</code> y <code>v1.2</code></p>',
    );

    const { container } = render(<SatteriMessageContent content="pdf" />);

    const link = screen.getByRole('link', { name: '/tmp/funny-u1/informe.pdf' });
    expect(link).toHaveAttribute('data-satteri-file-path', '/tmp/funny-u1/informe.pdf');
    expect(container.querySelector('a > code')?.textContent).toBe('src/a.ts');
    expect(screen.queryByRole('link', { name: 'v1.2' })).toBeNull();

    fireEvent.click(link);
    await waitFor(() =>
      expect(useMediaPreviewStore.getState().filePath).toBe('/tmp/funny-u1/informe.pdf'),
    );
    useMediaPreviewStore.getState().close();
  });

  test('a file:// link opens its path in the preview popup', async () => {
    useMediaPreviewStore.getState().close();
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<p><a href="file:///home/u/shot.png">shot.png</a></p>',
    );

    render(<SatteriMessageContent content="[shot.png](file:///home/u/shot.png)" />);
    fireEvent.click(screen.getByRole('link', { name: 'shot.png' }));

    await waitFor(() => expect(useMediaPreviewStore.getState().filePath).toBe('/home/u/shot.png'));
    useMediaPreviewStore.getState().close();
  });

  test('a relative file link rendered before its project loaded resolves on click', async () => {
    useMediaPreviewStore.getState().close();
    seedProjects([]);
    useProjectStore.setState({ selectedProjectId: 'p1' });
    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
      '<p><a href="docs/shot.png">shot.png</a></p>',
    );

    render(<SatteriMessageContent content="[shot.png](docs/shot.png)" />);
    const link = screen.getByRole('link', { name: 'shot.png' });
    // No project loaded yet: the link cannot be resolved nor point at an editor.
    expect(link).toHaveAttribute('href', 'docs/shot.png');

    seedProjects([buildProject({ id: 'p1', path: '/repo' })]);
    fireEvent.click(link);

    await waitFor(() =>
      expect(useMediaPreviewStore.getState().filePath).toBe('/repo/docs/shot.png'),
    );
    useMediaPreviewStore.getState().close();
    useProjectStore.setState({ selectedProjectId: null });
    seedProjects([]);
  });

  test('preserves the source text instead of switching markdown engines after a compiler failure', async () => {
    markdown.renderMarkdownToSafeHtml.mockRejectedValueOnce(new Error('WASM unavailable'));

    render(<SatteriMessageContent content="## Keep this message" />);

    const error = await screen.findByRole('alert');
    expect(error).toHaveAttribute('data-satteri-error', 'compile');
    expect(error).toHaveTextContent('## Keep this message');
    expect(screen.queryByTestId('satteri-markdown')).not.toBeInTheDocument();
  });

  test("sets a code block's layout classes before asynchronous syntax highlighting", async () => {
    markdown.renderMarkdownToSafeHtml.mockResolvedValueOnce(
      '<pre><code class="language-ts">const value = 1;</code></pre>',
    );

    render(<SatteriMessageContent content={'```ts\nconst value = 1;\n```'} />);

    const root = await screen.findByTestId('satteri-markdown');
    const pre = root.querySelector('pre');
    expect(pre).toHaveClass('scroll-fade-y', 'max-h-[50vh]', 'overflow-auto');
    // The copy button is placed against the block's wrapper.
    expect(pre?.parentElement).toHaveClass('relative');
    const code = root.querySelector('pre > code');
    expect(code).toHaveClass('hljs', 'block', 'font-mono', 'text-[length:var(--code-font-size)]');
  });

  test('uses icons for code-block copy feedback', async () => {
    markdown.renderMarkdownToSafeHtml.mockResolvedValueOnce(
      '<pre><code class="language-ts">const value = 1;</code></pre>',
    );

    render(<SatteriMessageContent content={'```ts\nconst value = 1;\n```'} />);

    const copyButton = await screen.findByRole('button', { name: 'Copy code' });
    expect(copyButton.querySelector('[data-satteri-copy-icon="copy"]')).toBeInTheDocument();
    expect(copyButton).not.toHaveTextContent('Copy');

    fireEvent.click(copyButton);

    await waitFor(() => expect(copyButton).toHaveAccessibleName('Copied'));
    expect(copyButton.querySelector('[data-satteri-copy-icon="check"]')).toHaveClass(
      'text-green-600',
    );
    expect(copyButton.querySelector('[data-satteri-copy-icon="check"]')).toBeInTheDocument();
    await waitFor(() => expect(copyButton).toHaveAccessibleName('Copy code'), { timeout: 3000 });
    expect(copyButton.querySelector('[data-satteri-copy-icon="copy"]')).toBeInTheDocument();
  });

  test('uses the final markdown text styling while the compiler is loading', () => {
    markdown.renderMarkdownToSafeHtml.mockImplementationOnce(() => new Promise(() => {}));

    const { container } = render(
      <SatteriMessageContent content="A message that is still compiling" />,
    );

    const pending = container.querySelector('[data-satteri-pending]');
    expect(pending).toBeInTheDocument();
    expect(pending).toHaveClass('prose', 'max-w-none', 'text-foreground', 'whitespace-pre-wrap');
    expect(pending).not.toHaveClass('text-muted-foreground');
  });

  test('keeps the rendered DOM while streamed text grows instead of remounting it', () => {
    markdown.renderReadyMarkdownToSafeHtml.mockImplementation((md: string) => `<p>${md}</p>`);

    const { rerender } = render(<SatteriMessageContent content="Hello" />);
    const root = screen.getByTestId('satteri-markdown');
    root.dataset.marker = 'first-mount';

    rerender(<SatteriMessageContent content="Hello world" />);

    const after = screen.getByTestId('satteri-markdown');
    expect(after).toBe(root);
    expect(after.dataset.marker).toBe('first-mount');
    expect(after).toHaveTextContent('Hello world');
  });

  test('a compile failure does not stick to the next message version', async () => {
    markdown.renderMarkdownToSafeHtml.mockRejectedValueOnce(new Error('bad delta'));

    const { rerender } = render(<SatteriMessageContent content="## broken" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('## broken');

    markdown.renderReadyMarkdownToSafeHtml.mockReturnValue('<h2>Fixed</h2>');
    rerender(<SatteriMessageContent content="## Fixed" />);

    expect(screen.getByRole('heading', { name: 'Fixed' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('thread links', () => {
    beforeEach(() => replaceDataLayer(createDataLayer({ userId: null })));

    function renderInApp(content: string) {
      return render(
        <MemoryRouter initialEntries={['/kanban']}>
          <TooltipProvider delayDuration={0}>
            <SatteriMessageContent content={content} />
            <Location />
          </TooltipProvider>
        </MemoryRouter>,
      );
    }

    test('a link to a funny thread shows a chip that opens the thread in the app', () => {
      seedProjectThreads({ p1: [buildThread({ id: 't1', title: 'Fix the graph' })] });
      markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
        '<p>See <a href="/acme/projects/p1/threads/t1">the thread</a> and ' +
          '<a href="https://example.com/x">docs</a></p>',
      );

      renderInApp('See [the thread](/acme/projects/p1/threads/t1)');

      const chip = screen.getByTestId('message-thread-link-t1');
      expect(chip).toHaveTextContent('Fix the graph');
      expect(screen.getByText('the thread').closest('a')?.hidden).toBe(true);
      // Other http(s) links keep their external-link behaviour.
      expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('target', '_blank');

      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      fireEvent(chip, click);
      expect(click.defaultPrevented).toBe(true);
      expect(screen.getByTestId('location')).toHaveTextContent('/threads?thread=t1');
    });

    test('a thread that cannot be read leaves the link as written', async () => {
      const getThread = vi
        .spyOn(threadsApi, 'getThread')
        .mockReturnValue(errAsync({ type: 'FORBIDDEN', message: 'No access' }));
      markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(
        '<p><a href="/threads?thread=gone">the thread</a></p>',
      );

      renderInApp('[the thread](/threads?thread=gone)');

      await waitFor(() =>
        expect(screen.getByRole('link', { name: 'the thread' }).hidden).toBe(false),
      );
      expect(screen.getByRole('link', { name: 'the thread' })).toHaveAttribute(
        'href',
        '/threads?thread=gone',
      );
      expect(screen.queryByTestId('message-thread-link-gone')).toBeNull();
      getThread.mockRestore();
    });
  });

  describe('GitHub references', () => {
    const PULL = 'https://github.com/acme/app/pull';
    const item = (number: number, kind: 'pr' | 'issue', state: 'open' | 'closed' | 'merged') => ({
      kind,
      number,
      state,
      title: `Item ${number}`,
      url: `https://github.com/acme/app/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
    });
    let githubItem: ReturnType<typeof vi.spyOn>;
    let remoteUrl: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      replaceDataLayer(createDataLayer({ userId: null }));
      seedProjectThreads({ p1: [buildThread({ id: 't1', projectId: 'p1' })] });
      remoteUrl = vi
        .spyOn(gitApi, 'projectGetRemoteUrl')
        .mockReturnValue(okAsync({ remoteUrl: 'git@github.com:acme/app.git' }));
      githubItem = vi.spyOn(githubApi, 'githubItem').mockImplementation((_project, number) => {
        if (number === 716) return okAsync(item(716, 'pr', 'merged'));
        if (number === 717) return okAsync(item(717, 'pr', 'open'));
        if (number === 595) return okAsync(item(595, 'issue', 'closed'));
        return errAsync({ type: 'NOT_FOUND', message: 'Not found' });
      });
    });
    afterEach(() => {
      githubItem.mockRestore();
      remoteUrl.mockRestore();
      useGitHubItemViewerStore.getState().close();
    });

    function renderInThread(html: string, githubRefs = true) {
      markdown.renderReadyMarkdownToSafeHtml.mockReturnValue(html);
      return render(
        <MemoryRouter>
          <TooltipProvider delayDuration={0}>
            <ThreadProvider threadId="t1">
              <SatteriMessageContent content="message" githubRefs={githubRefs} />
            </ThreadProvider>
          </TooltipProvider>
        </MemoryRouter>,
      );
    }

    test('text and links that name a PR or an issue show its chip and state', async () => {
      renderInThread(
        `<p>Enqueue <strong>PR #716</strong>, <a href="${PULL}/717">PR #717</a>, #595</p>`,
      );

      const merged = await screen.findByTestId('message-github-pr-716');
      expect(screen.getByTestId('message-github-pr-716-icon-MERGED')).toBeInTheDocument();
      expect(await screen.findByTestId('message-github-pr-717')).toBeInTheDocument();
      expect(await screen.findByTestId('message-github-issue-595-icon-closed')).toBeInTheDocument();
      expect(screen.getByText('PR #717').hidden).toBe(true);

      fireEvent.click(merged);
      expect(useGitHubItemViewerStore.getState().target).toMatchObject({
        kind: 'pr',
        projectId: 'p1',
        number: 716,
      });
    });

    test('a number that does not exist and an item of another repository stay as written', async () => {
      const { container } = renderInThread(
        '<p>See #999 and <a href="https://github.com/other/repo/pull/716">#716</a></p>',
      );

      await waitFor(() => expect(githubItem).toHaveBeenCalledWith('p1', 999));
      expect(githubItem).toHaveBeenCalledTimes(1);
      expect(container.textContent).toBe('See #999 and #716');
      expect(screen.getByRole('link', { name: '#716' })).toBeVisible();
    });

    test('content that is not a thread message (a file preview) keeps its text', () => {
      const { container } = renderInThread('<p>PR #716</p>', false);
      expect(container.querySelector('[data-satteri-github-ref]')).toBeNull();
    });
  });
});
