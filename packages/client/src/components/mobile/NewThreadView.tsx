import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { MobileHeader } from '@/components/mobile/MobileHeader';
import { PromptInput } from '@/components/PromptInput';
import { NewThreadContextBar } from '@/components/thread/NewThreadContextBar';
import { EmptyState } from '@/components/ui/empty-state';
import { useProjectThreadMode } from '@/data/runner/hooks';
import { useThreadCreation } from '@/hooks/use-thread-creation';
import { useThreadStore } from '@/stores/thread-store';

interface Props {
  projectId: string;
  onBack: () => void;
  onCreated: (threadId: string) => void;
}

export function NewThreadView({ projectId, onBack, onCreated }: Props) {
  const { t } = useTranslation();
  const loadThreadsForProject = useThreadStore((s) => s.loadThreadsForProject);
  // Local/worktree comes from the caller's runtime row (project-runtime-settings).
  const defaultThreadMode = useProjectThreadMode(projectId);

  const { creating, createThread } = useThreadCreation({
    projectId,
    defaultThreadMode,
    onSuccess: async (threadId) => {
      await loadThreadsForProject(projectId);
      onCreated(threadId);
    },
  });

  return (
    <>
      <MobileHeader onBack={onBack} title={t('thread.newThread', 'New Thread')} />
      <EmptyState
        icon={Sparkles}
        title={t('thread.whatShouldAgentDo')}
        description={t('thread.describeTask')}
      />
      <div className="px-3 pb-3">
        <PromptInput
          onSubmit={createThread}
          loading={creating}
          isNewThread
          showBacklog
          projectId={projectId}
          newThreadContextBar={<NewThreadContextBar projectId={projectId} />}
        />
      </div>
    </>
  );
}
