/**
 * Boards in the data layer (openspec board-artifacts): a board is read once
 * and refetched only when an `artifact:board_updated` notice names a newer
 * version; a board the caller cannot read shows as unavailable.
 */
import { afterEach, beforeEach, describe, expect, test, vi, mock } from 'bun:test';

import type { BoardArtifact } from '@funny/shared/contracts/artifacts';
import { renderHook, waitFor } from '@testing-library/react';
import { errAsync, okAsync } from 'neverthrow';

const getBoard = vi.fn();
mock.module('@/lib/api/artifacts', () => ({ artifactsApi: { getBoard } }));

import { useBoard } from '@/data/boards/hooks';
import { applyBoardUpdated } from '@/data/boards/queries';

import { installTestDataLayer, resetTestDataLayer } from '../helpers/data-layer-harness';

const board = (version: number): BoardArtifact => ({
  id: 'b1',
  threadId: 't1',
  title: 'Flow',
  version,
  document: [],
  createdAt: '2026-12-18T00:00:00.000Z',
});

describe('boards data', () => {
  beforeEach(() => {
    installTestDataLayer();
    getBoard.mockReset();
  });
  afterEach(() => resetTestDataLayer());

  test('a notice of a newer version refetches, an older or equal one does not', async () => {
    getBoard.mockImplementation(() => okAsync(board(2)));
    const { result } = renderHook(() => useBoard('b1'));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready' }));
    expect(getBoard).toHaveBeenCalledTimes(1);

    applyBoardUpdated({ artifactId: 'b1', version: 2 });
    applyBoardUpdated({ artifactId: 'b1', version: 1 });
    expect(getBoard).toHaveBeenCalledTimes(1);

    getBoard.mockImplementation(() => okAsync(board(3)));
    applyBoardUpdated({ artifactId: 'b1', version: 3 });
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: 'ready', board: { version: 3 } }),
    );
    expect(getBoard).toHaveBeenCalledTimes(2);
  });

  test('a board the caller cannot read is unavailable', async () => {
    getBoard.mockImplementation(() => errAsync({ type: 'NOT_FOUND', message: 'Board not found' }));
    const { result } = renderHook(() => useBoard('gone'));
    await waitFor(() => expect(result.current).toEqual({ status: 'unavailable' }), {
      timeout: 5000,
    });
  });
});
