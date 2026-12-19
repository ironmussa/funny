/**
 * The Artifacts view (openspec form-artifacts): what the caller made to hand to
 * someone else. Today that is forms: questionnaires answered through a link by
 * a person with no funny account. The list follows the project scope.
 */

import { ClipboardList, Plus, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useArtifacts } from '@/data/artifacts/hooks';
import { refreshArtifacts } from '@/data/artifacts/queries';
import { useProjectScope } from '@/hooks/use-project-scope';
import type { ArtifactInfo } from '@/lib/api/artifacts';
import { cn } from '@/lib/utils';

import { ArtifactDetail } from './ArtifactDetail';
import { BoardArtifactDetail } from './BoardArtifactDetail';
import { NewFormDialog } from './NewFormDialog';
import { NewLinkNotice, type NewLink } from './NewLinkNotice';

/** The most answers any link of the artifact holds. */
const bestAnswered = (artifact: ArtifactInfo) =>
  artifact.links.reduce((best, link) => Math.max(best, link.answered), 0);

/** One artifact in the list: a form's progress, or a board's version. */
function ArtifactListItem({
  artifact,
  selected,
  onSelect,
}: {
  artifact: ArtifactInfo;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(artifact.id)}
        data-testid={`artifact-item-${artifact.id}`}
        className={cn(
          'flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent',
          selected && 'bg-accent',
        )}
      >
        <span className="truncate font-medium">{artifact.title}</span>
        <span className="text-muted-foreground text-xs tabular-nums">
          {artifact.type === 'board'
            ? t('artifacts.boardVersion', 'Board, version {{version}}', {
                version: artifact.version ?? 1,
              })
            : t('artifacts.itemProgress', '{{answered}} of {{total}} answered', {
                answered: bestAnswered(artifact),
                total: artifact.questionCount,
              })}
        </span>
      </button>
    </li>
  );
}

/** The chosen artifact: a board drawn, or a form with its links and answers. */
function SelectedArtifact({
  artifact,
  onNewLink,
}: {
  artifact: ArtifactInfo;
  onNewLink: (link: NewLink) => void;
}) {
  return artifact.type === 'board' ? (
    <BoardArtifactDetail artifact={artifact} />
  ) : (
    <ArtifactDetail artifactId={artifact.id} onNewLink={onNewLink} />
  );
}

export function ArtifactsView() {
  const { t } = useTranslation();
  const scope = useProjectScope();
  const artifacts = useArtifacts();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newLink, setNewLink] = useState<NewLink | null>(null);

  const shown = useMemo(() => {
    if (!artifacts || scope.projectIds.length === 0) return artifacts;
    return artifacts.filter(
      (a) => a.projectId !== undefined && scope.projectIds.includes(a.projectId),
    );
  }, [artifacts, scope.projectIds]);
  const selected = shown?.find((artifact) => artifact.id === selectedId) ?? shown?.[0];

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-testid="artifacts-view">
      <div className="border-border flex items-center gap-3 border-b px-4 py-3">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
          <ClipboardList className="icon-sm text-muted-foreground" />
          {t('artifacts.title', 'Artifacts')}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => refreshArtifacts()}
          data-testid="artifacts-refresh"
        >
          <RefreshCw />
          {t('artifacts.refresh', 'Refresh')}
        </Button>
        <Button size="sm" onClick={() => setCreating(true)} data-testid="artifacts-new-form">
          <Plus />
          {t('artifacts.newForm', 'New form')}
        </Button>
      </div>

      {newLink && <NewLinkNotice link={newLink} onDismiss={() => setNewLink(null)} />}

      {!shown ? (
        <LoadingState testId="artifacts-loading" />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={ClipboardList}
          title={t('artifacts.empty', 'No artifacts yet')}
          description={t(
            'artifacts.emptyHint',
            'Make a form from a questionnaire and send its link. Whoever answers needs no account.',
          )}
          testId="artifacts-empty"
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <ScrollArea variant="divided-end" className="w-72 shrink-0">
            <ul className="flex flex-col gap-0.5 p-2">
              {shown.map((artifact) => (
                <ArtifactListItem
                  key={artifact.id}
                  artifact={artifact}
                  selected={artifact.id === selected?.id}
                  onSelect={setSelectedId}
                />
              ))}
            </ul>
          </ScrollArea>
          {selected && (
            <SelectedArtifact key={selected.id} artifact={selected} onNewLink={setNewLink} />
          )}
        </div>
      )}

      <NewFormDialog
        open={creating}
        projectId={scope.projectId ?? undefined}
        onOpenChange={setCreating}
        onCreated={(created) => {
          setSelectedId(created.artifact.id);
          setNewLink({ title: created.artifact.title, path: created.link.path });
        }}
      />
    </div>
  );
}
