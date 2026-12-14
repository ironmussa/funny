import { X, Folder } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import type { GitProgressStep } from '@/components/GitProgressModal';
import { PromptInput } from '@/components/PromptInput';
import { PowerlineBar } from '@/components/ui/powerline-bar';
import { colorFromName, darkenHex } from '@/components/ui/project-chip';
import { useProjectById } from '@/data/projects/hooks';
import type { SubmitFn } from '@/hooks/prompt-input-types';
import { stripAnsi } from '@/lib/ansi-to-html';
import { useThreadSelector } from '@/stores/thread-context';

import { AgentWorkingIndicator } from './AgentWorkingIndicator';
import { UserMessageCard, type UserMessageCardProps } from './UserMessageCard';

/** The submitted message as the card shows it, images included, so the swap to
 * the real conversation does not make the attachments pop in. */
export type PreparationMessageMetadata = Pick<
  UserMessageCardProps,
  'model' | 'permissionMode' | 'effort' | 'timestamp' | 'images'
>;

const ignoreSubmit = async () => false;
const NO_STEPS: GitProgressStep[] = [];

/**
 * Conversation placeholder while the server creates the thread or prepares its
 * worktree. Mirrors `MessageStreamShell`'s DOM (scroll viewport, content stack,
 * user message row, status tail, sticky prompt dock) so the swap to the real
 * conversation keeps every element in place.
 */
export function ThreadPreparationView({
  prompt,
  projectId,
  metadata,
  steps = NO_STEPS,
  onRetry,
  retrying = false,
  statusCard,
}: {
  prompt?: string;
  projectId?: string;
  metadata?: PreparationMessageMetadata;
  steps?: GitProgressStep[];
  /**
   * Set when the preparation failed and can be retried: the prompt dock is
   * enabled and submitting it retries (e.g. a sandbox whose setup failed).
   */
  onRetry?: SubmitFn;
  /** True while the retry request is in flight. */
  retrying?: boolean;
  /** Shown under the message instead of the step indicator (a worktree's card). */
  statusCard?: ReactNode;
}) {
  const { t } = useTranslation();
  // A failed step wins: it is what the user must see (with its error), not the
  // last step of the list.
  const step =
    steps.find((item) => item.status === 'failed') ??
    steps.find((item) => item.status === 'running') ??
    steps.at(-1);
  const failed = step?.status === 'failed';

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      data-testid="thread-preparation-view"
    >
      <div className="flex min-h-0 min-w-0 flex-1 [scrollbar-gutter:stable] flex-col overflow-x-hidden overflow-y-auto overscroll-y-contain">
        <div className="mx-auto w-full max-w-3xl min-w-0 space-y-4 px-4 pt-1 pb-4 md:pt-4">
          {prompt && (
            <div className="relative pt-3">
              <UserMessageCard content={prompt} {...metadata} />
            </div>
          )}
          {statusCard ??
            (failed ? (
              <div
                role="status"
                className="border-destructive/40 bg-destructive/5 text-muted-foreground rounded-md border px-3 py-2 text-sm"
                data-testid="thread-preparation-status"
              >
                <div className="flex items-center gap-2.5">
                  <X
                    className="text-destructive icon-sm shrink-0"
                    data-testid="thread-preparation-failed"
                  />
                  <span className="text-destructive text-xs font-medium">{step?.label}</span>
                </div>
                {step?.error && (
                  <p className="text-destructive mt-2 text-xs whitespace-pre-wrap">
                    {stripAnsi(step.error)}
                  </p>
                )}
              </div>
            ) : (
              <AgentWorkingIndicator
                data-testid="thread-preparation-status"
                label={step?.label ?? t('common.preparing', 'Preparing…')}
                startedAt={metadata?.timestamp}
              />
            ))}
        </div>

        <div className="grow" aria-hidden="true" />

        <fieldset disabled={!onRetry} className="bg-background sticky bottom-0 z-30 min-w-0">
          <PromptInput
            onSubmit={onRetry ?? ignoreSubmit}
            loading={!onRetry || retrying}
            projectId={projectId}
            placeholder={
              onRetry
                ? t('thread.retrySandboxPrompt', 'Write a message to retry the sandbox…')
                : t('thread.nextPrompt')
            }
          />
          {projectId && <PreparationFooter projectId={projectId} />}
        </fieldset>
      </div>
    </div>
  );
}

/**
 * Holds the place of the prompt's footer (`PromptFooterBar`: the thread's
 * powerline), which only shows once the thread is loaded. Without it the prompt
 * box sits lower here and jumps up when the conversation replaces this view.
 */
function PreparationFooter({ projectId }: { projectId: string }) {
  const project = useProjectById(projectId);
  // A loaded thread in context: the prompt shows its own powerline.
  const promptHasFooter = useThreadSelector((thread) => thread !== null);
  if (!project || promptHasFooter) return null;
  const color = darkenHex(project.color || colorFromName(project.name), 0.1);
  return (
    <div
      className="mt-1.5 flex min-h-6 items-center gap-2 px-2"
      data-testid="thread-preparation-footer"
    >
      <PowerlineBar
        segments={[{ key: 'project', icon: Folder, label: project.name, color }]}
        size="sm"
        tooltips={false}
        className="min-w-0 shrink"
      />
    </div>
  );
}
