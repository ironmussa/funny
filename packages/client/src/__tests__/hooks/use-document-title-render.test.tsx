import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';

import { buildThread, buildThreadWithMessages, seedProjectThreads } from '@/data/threads/testing';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useThreadStore, type ThreadWithMessages } from '@/stores/thread-store';
import { useUIStore } from '@/stores/ui-store';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

/**
 * `useDocumentTitle` runs in the app root. The loaded payload (`activeThread`)
 * is replaced on every streaming flush, so selecting it whole re-rendered the
 * root at stream rate. It must re-render only when a field the title reads
 * changes.
 */

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/scratch/scratch-1']}>{children}</MemoryRouter>
);

function loaded(overrides: Partial<ThreadWithMessages> = {}): ThreadWithMessages {
  return buildThreadWithMessages({
    id: 'scratch-1',
    projectId: '',
    isScratch: true,
    mode: 'local',
    title: 'regex test',
    ...overrides,
  });
}

beforeEach(() => installTestDataLayer());
afterEach(() => {
  resetTestDataLayer();
  useThreadStore.setState({ selectedThreadId: null, activeThread: null, threadDataById: {} });
  useUIStore.setState({ gridSelectedThreadId: null });
});

describe('useDocumentTitle in the grid', () => {
  test('shows the title of the selected grid column, which has no URL', () => {
    seedProjectThreads({
      p1: [
        buildThread({ id: 't1', projectId: 'p1', title: 'First thread' }),
        buildThread({ id: 't2', projectId: 'p1', title: 'Second thread' }),
      ],
    });
    useUIStore.setState({ gridSelectedThreadId: 't1' });
    renderHook(() => useDocumentTitle(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <MemoryRouter initialEntries={['/threads']}>{children}</MemoryRouter>
      ),
    });
    expect(document.title).toBe('funny — First thread');

    act(() => useUIStore.setState({ gridSelectedThreadId: 't2' }));
    expect(document.title).toBe('funny — Second thread');
  });
});

test('the last visited thread does not name a page with no thread open', () => {
  useThreadStore.setState({ selectedThreadId: 'scratch-1', activeThread: loaded() });
  renderHook(() => useDocumentTitle(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={['/kanban']}>{children}</MemoryRouter>
    ),
  });
  expect(document.title).toBe('funny');
});

describe('useDocumentTitle re-renders', () => {
  test('a streaming flush of the loaded payload does not re-render; a title change does', () => {
    useThreadStore.setState({ threadDataById: { 'scratch-1': loaded() } });
    let renders = 0;
    renderHook(
      () => {
        renders++;
        useDocumentTitle();
      },
      { wrapper },
    );
    expect(document.title).toBe('funny — regex test');
    const before = renders;

    // Streaming flushes: new payload objects, new messages, same title fields.
    for (let i = 0; i < 5; i++) {
      act(() => {
        const prev = useThreadStore.getState().threadDataById['scratch-1'];
        useThreadStore.setState({
          threadDataById: {
            'scratch-1': {
              ...prev,
              messages: [
                ...prev.messages,
                {
                  id: `m${i}`,
                  threadId: prev.id,
                  role: 'assistant',
                  content: `chunk ${i}`,
                  timestamp: '2026-01-01T00:00:00.000Z',
                },
              ],
            },
          },
        });
      });
    }
    expect(renders).toBe(before);

    act(() => {
      useThreadStore.setState({ threadDataById: { 'scratch-1': loaded({ title: 'renamed' }) } });
    });
    expect(renders).toBe(before + 1);
    expect(document.title).toBe('funny — renamed');
  });
});
