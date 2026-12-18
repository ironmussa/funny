/**
 * A board in the Artifacts view (board-artifacts): its owner sees it here,
 * drawn, including after its thread is gone, and deletes it here.
 */
import { useTranslation } from 'react-i18next';

import { BoardView } from '@/components/board/BoardView';
import type { ArtifactInfo } from '@/lib/api/artifacts';

import { ArtifactDeleteButton } from './ArtifactDeleteButton';

export function BoardArtifactDetail({ artifact }: { artifact: ArtifactInfo }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid={`artifact-detail-${artifact.id}`}>
      <div className="border-border flex items-center gap-3 border-b px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-base font-medium">{artifact.title}</h3>
          <span className="text-muted-foreground text-xs tabular-nums">
            {t('artifacts.boardVersion', 'Board, version {{version}}', {
              version: artifact.version ?? 1,
            })}
          </span>
        </div>
        <ArtifactDeleteButton
          artifactId={artifact.id}
          title={t('artifacts.deleteBoardTitle', 'Delete this board?')}
          hint={t(
            'artifacts.deleteBoardHint',
            'It disappears from its thread for everyone who can see it. This cannot be undone.',
          )}
        />
      </div>
      <BoardView boardId={artifact.id} className="min-h-0 flex-1" />
    </div>
  );
}
