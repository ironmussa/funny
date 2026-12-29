import type { Project } from '@funny/shared';
import { FolderIcon, Plus, Settings } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MobileHeader } from '@/components/mobile/MobileHeader';
import { PullToRefresh } from '@/components/mobile/PullToRefresh';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { useProjectStore } from '@/stores/project-store';

import { MobileNotifications } from './MobileNotifications';

interface Props {
  projects: Project[];
  onAddProject: () => void;
  onSelect: (id: string) => void;
  onSettings: () => void;
}

export function ProjectListView({ projects, onSelect, onAddProject, onSettings }: Props) {
  const { t } = useTranslation();
  const loadProjects = useProjectStore((s) => s.loadProjects);

  // Tap feedback: highlight the tapped row firmly, then navigate so the
  // confirmation is visible even on a quick tap (the list unmounts on nav).
  const [pressedId, setPressedId] = useState<string | null>(null);
  const handleSelect = (id: string) => {
    setPressedId(id);
    setTimeout(() => onSelect(id), 120);
  };
  return (
    <>
      <MobileHeader
        title={
          <span className="flex items-center gap-2">
            <img
              src="/favicon.svg"
              alt=""
              aria-hidden="true"
              className="icon-lg shrink-0"
              data-testid="mobile-project-list-home-icon"
            />
            funny
          </span>
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="icon-touch"
              onClick={onAddProject}
              aria-label={t('sidebar.addProject')}
              data-testid="mobile-add-project"
            >
              <Plus />
            </Button>
            <Button
              variant="ghost"
              size="icon-touch"
              onClick={onSettings}
              aria-label={t('settings.title')}
              data-testid="mobile-open-preferences"
            >
              <Settings />
            </Button>
          </>
        }
      />
      <MobileNotifications />
      <PullToRefresh onRefresh={loadProjects}>
        <ScrollArea className="flex-1">
          {projects.length === 0 ? (
            <EmptyState
              title={t('sidebar.noProjects')}
              action={<Button onClick={onAddProject}>{t('sidebar.addProject')}</Button>}
            />
          ) : (
            <div className="space-y-1 p-2">
              {projects.map((project) => (
                <button
                  key={project.id}
                  onClick={() => handleSelect(project.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left hover:bg-accent',
                    pressedId === project.id ? 'bg-accent' : 'active:bg-accent',
                  )}
                >
                  <FolderIcon className="icon-lg text-muted-foreground shrink-0" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{project.name}</div>
                    <div className="text-muted-foreground truncate text-xs">{project.path}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </ScrollArea>
      </PullToRefresh>
    </>
  );
}
