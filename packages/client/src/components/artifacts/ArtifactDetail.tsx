import { Link2Off, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/ui/copy-button';
import { Input } from '@/components/ui/input';
import { LabelBadge } from '@/components/ui/label-badge';
import { LoadingState } from '@/components/ui/loading-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { toast } from '@/components/ui/toast';
import { createArtifactLink, removeArtifact, revokeArtifactLink } from '@/data/artifacts/actions';
import { useArtifact } from '@/data/artifacts/hooks';
import {
  artifactsApi,
  type ArtifactDetail as Artifact,
  type ArtifactLinkInfo,
} from '@/lib/api/artifacts';
import { cn } from '@/lib/utils';

import type { NewLink } from './NewLinkNotice';

interface Props {
  artifactId: string;
  onNewLink: (link: NewLink) => void;
}

type LinkState = 'revoked' | 'completed' | 'in-progress' | 'opened' | 'not-opened';

/** A link's state, from what the server recorded about it. */
export function linkState(link: ArtifactLinkInfo): LinkState {
  if (link.revokedAt) return 'revoked';
  if (link.submittedAt) return 'completed';
  if (link.answered > 0) return 'in-progress';
  return link.openedAt ? 'opened' : 'not-opened';
}

const STATE_TONE = {
  revoked: 'neutral',
  completed: 'success',
  'in-progress': 'info',
  opened: 'info',
  'not-opened': 'neutral',
} as const;

const STATE_LABEL: Record<LinkState, [key: string, fallback: string]> = {
  revoked: ['artifacts.state.revoked', 'Revoked'],
  completed: ['artifacts.state.completed', 'Completed'],
  'in-progress': ['artifacts.state.inProgress', 'In progress'],
  opened: ['artifacts.state.opened', 'Opened'],
  'not-opened': ['artifacts.state.notOpened', 'Not opened'],
};

/** One artifact: its links with their progress, and the answers of the link picked. */
export function ArtifactDetail({ artifactId, onNewLink }: Props) {
  const { t } = useTranslation();
  const artifact = useArtifact(artifactId);
  const [linkId, setLinkId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  if (!artifact) return <LoadingState testId="artifact-detail-loading" />;

  const link = artifact.links.find((entry) => entry.id === linkId) ?? artifact.links[0];
  const answers = artifact.responses.find((entry) => entry.linkId === link?.id)?.answers ?? {};

  const addLink = async () => {
    const created = await createArtifactLink(artifact.id, label.trim() || undefined);
    if (created.isErr()) {
      toast.error(created.error.message);
      return;
    }
    setLabel('');
    setLinkId(created.value.link.id);
    onNewLink({ title: artifact.title, path: created.value.path });
  };

  const revoke = async (id: string) => {
    const revoked = await revokeArtifactLink(artifact.id, id);
    if (revoked.isErr()) toast.error(revoked.error.message);
  };

  const remove = async () => {
    const removed = await removeArtifact(artifact.id);
    if (removed.isErr()) toast.error(removed.error.message);
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid={`artifact-detail-${artifact.id}`}>
      <div className="border-border flex items-center gap-3 border-b px-4 py-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-base font-medium">{artifact.title}</h3>
          <span className="text-muted-foreground text-xs">
            {t('artifacts.questionCount', '{{count}} questions', { count: artifact.questionCount })}
          </span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setConfirmDelete(true)}
          data-testid="artifact-delete"
        >
          <Trash2 />
          {t('common.delete', 'Delete')}
        </Button>
      </div>

      <div className="border-border flex flex-col gap-2 border-b px-4 py-3">
        <ul className="flex flex-col gap-1">
          {artifact.links.map((entry) => {
            const state = linkState(entry);
            const [key, fallback] = STATE_LABEL[state];
            return (
              <li
                key={entry.id}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2 py-1 text-sm',
                  entry.id === link?.id && 'bg-accent',
                )}
              >
                <button
                  type="button"
                  onClick={() => setLinkId(entry.id)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  data-testid={`artifact-link-${entry.id}`}
                >
                  <span className="truncate">
                    {entry.label ?? t('artifacts.unnamedLink', 'Unnamed link')}
                  </span>
                  <LabelBadge tone={STATE_TONE[state]}>{t(key, fallback)}</LabelBadge>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {entry.answered}/{artifact.questionCount}
                  </span>
                </button>
                <CopyButton
                  value={() => answersMarkdown(artifact.id, entry.id)}
                  label={t('artifacts.copyMarkdown', 'Copy answers as Markdown')}
                  data-testid={`artifact-link-copy-${entry.id}`}
                />
                {!entry.revokedAt && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => void revoke(entry.id)}
                    aria-label={t('artifacts.revoke', 'Revoke link')}
                    title={t('artifacts.revoke', 'Revoke link')}
                    data-testid={`artifact-link-revoke-${entry.id}`}
                  >
                    <Link2Off />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-2">
          <Input
            value={label}
            maxLength={120}
            className="max-w-xs"
            placeholder={t('artifacts.linkLabelPlaceholder', 'Who is it for? (optional)')}
            aria-label={t('artifacts.linkLabel', 'Who the link is for')}
            data-testid="artifact-link-label"
            onChange={(event) => setLabel(event.target.value)}
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => void addLink()}
            data-testid="artifact-link-add"
          >
            <Plus />
            {t('artifacts.newLink', 'New link')}
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <Answers artifact={artifact} answers={answers} />
      </ScrollArea>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent data-testid="artifact-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('artifacts.deleteTitle', 'Delete this form?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                'artifacts.deleteHint',
                'Its links stop working and every answer is deleted. This cannot be undone.',
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="artifact-delete-cancel">
              {t('common.cancel', 'Cancel')}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()} data-testid="artifact-delete-confirm">
              {t('common.delete', 'Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** A link's answers as the questionnaire's Markdown, read when the copy button is pressed. */
async function answersMarkdown(artifactId: string, linkId: string): Promise<string> {
  const result = await artifactsApi.artifactAnswersMarkdown(artifactId, linkId);
  if (result.isErr()) throw new Error(result.error.message);
  return result.value.markdown;
}

/** Every question with the picked link's answer. A respondent's text is rendered as text. */
function Answers({ artifact, answers }: { artifact: Artifact; answers: Record<string, string> }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-6" data-testid="artifact-answers">
      {artifact.content.sections.map((section) => (
        <section key={section.title} className="flex flex-col gap-3">
          <h4 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            {section.title}
          </h4>
          {section.questions.map((question) => {
            const answer = answers[question.id]?.trim();
            return (
              <div key={question.id} className="flex flex-col gap-1">
                <p className="text-sm font-medium">{question.text}</p>
                {answer ? (
                  <p
                    className="text-sm whitespace-pre-wrap"
                    data-testid={`artifact-answer-${question.id}`}
                  >
                    {answer}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-sm">
                    {t('artifacts.noAnswer', 'No answer')}
                  </p>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
