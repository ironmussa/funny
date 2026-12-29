import { describe, expect, test, mock } from 'bun:test';

import { screen } from '@testing-library/react';

import { ThreadTitle } from '@/components/thread/ThreadTitle';

import { renderWithProviders } from '../helpers/render';

mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

describe('ThreadTitle', () => {
  test('does not capitalize URL titles', () => {
    renderWithProviders(
      <ThreadTitle thread={{ title: 'https://example.com/goliiive-v3/issue/GOL-773/example' }} />,
    );

    expect(
      screen.getByText('https://example.com/goliiive-v3/issue/GOL-773/example'),
    ).not.toHaveClass('first-letter:uppercase');
  });

  test('keeps capitalizing normal prose titles', () => {
    renderWithProviders(<ThreadTitle thread={{ title: 'fix the linear issue' }} />);

    expect(screen.getByText('fix the linear issue')).toHaveClass('first-letter:uppercase');
  });

  test('allows multiline card titles to use their line clamp', () => {
    renderWithProviders(<ThreadTitle thread={{ title: 'A title that can wrap' }} variant="card" />);

    const title = screen.getByText('A title that can wrap');
    expect(title).toHaveClass('line-clamp-3');
    expect(title).not.toHaveClass('truncate');
  });

  test('replaces a Linear issue URL with a compact issue badge', () => {
    renderWithProviders(
      <ThreadTitle
        thread={{
          title:
            '/fix-linear https://linear.app/goliiive-v3/issue/GOL-728/core-catalogo-publico-con',
        }}
      />,
    );

    expect(screen.getByTestId('thread-title-slash-command')).toHaveTextContent('fix-linear');
    expect(screen.queryByText(/https:\/\/linear\.app/)).not.toBeInTheDocument();
    expect(screen.getByTestId('thread-title-linear-issue')).toHaveTextContent('Linear');
    expect(screen.getByTestId('thread-title-linear-issue')).toHaveTextContent('GOL-728');
  });

  test('replaces a GitHub PR URL with a compact PR badge', () => {
    renderWithProviders(
      <ThreadTitle
        thread={{
          title:
            'Puedes revisar este PR https://github.com/goliiive/goliiive-v2/pull/84 pero eta contra QA',
        }}
      />,
    );

    expect(screen.queryByText(/https:\/\/github\.com/)).not.toBeInTheDocument();
    const beforePr = screen.getByText('Puedes revisar este PR');
    const prBadge = screen.getByTestId('thread-title-github-pr');
    const afterPr = screen.getByText('pero eta contra QA');

    expect(screen.getByTestId('thread-title-github-pr')).toHaveTextContent('#84');
    expect(screen.getByTestId('thread-title-github-pr')).toHaveAttribute(
      'href',
      'https://github.com/goliiive/goliiive-v2/pull/84',
    );
    expect(beforePr.compareDocumentPosition(prBadge) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(prBadge.compareDocumentPosition(afterPr) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  test('uses compact token sizing when requested for sidebar rows', () => {
    renderWithProviders(
      <ThreadTitle
        thread={{ title: '/fix-linear https://linear.app/goliiive-v3/issue/GOL-733/example' }}
        variant="row"
      />,
    );

    expect(screen.getByTestId('thread-title-slash-command')).toHaveClass('h-4');
    expect(screen.getByTestId('thread-title-linear-issue')).toHaveClass('h-4');
  });

  test('uses title token sizing for the main thread title', () => {
    renderWithProviders(
      <ThreadTitle
        thread={{ title: '/fix-linear https://linear.app/goliiive-v3/issue/GOL-733/example' }}
        variant="header"
      />,
    );

    expect(screen.getByTestId('thread-title-slash-command')).toHaveClass('h-5');
    expect(screen.getByTestId('thread-title-linear-issue')).toHaveClass('h-5');
  });

  test('has no link inside a button or a menu item, and falls back without a title', () => {
    const { container, unmount } = renderWithProviders(
      <ThreadTitle
        thread={{
          title: 'review https://github.com/o/r/pull/84 for https://linear.app/x/issue/GOL-7/y',
          projectId: 'p1',
        }}
        variant="inline"
      />,
    );
    expect(screen.getByTestId('thread-title-github-pr')).toHaveTextContent('#84');
    expect(screen.getByTestId('thread-title-linear-issue')).toHaveTextContent('GOL-7');
    expect(container.querySelector('a, button')).toBeNull();
    unmount();

    renderWithProviders(<ThreadTitle thread={{ title: null }} variant="inline" fallback="Gone" />);
    expect(screen.getByText('Gone')).toBeInTheDocument();
  });
});
