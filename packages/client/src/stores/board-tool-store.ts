import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * The board the workbench's Board tool shows (board-artifacts): the one last
 * opened from a board's card in the conversation. Kept in localStorage, since
 * the workbench restores the tab itself after a reload.
 */
interface BoardToolState {
  boardId: string | null;
}

export const useBoardToolStore = create<BoardToolState>()(
  persist((): BoardToolState => ({ boardId: null }), { name: 'funny:board-tool' }),
);
