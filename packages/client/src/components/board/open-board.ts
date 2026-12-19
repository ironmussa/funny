import { openTool } from '@/components/workbench/workbench-controller';
import { useBoardToolStore } from '@/stores/board-tool-store';

/** Show a board in the workbench's Board tool (board-artifacts). */
export function openBoardInWorkbench(boardId: string): void {
  useBoardToolStore.setState({ boardId });
  openTool('board');
}
