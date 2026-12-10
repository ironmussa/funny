import { Filter } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { colorFromName } from '@/components/ui/project-chip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

/**
 * The project filter of a view's header: opens the project filter (the same
 * window as Ctrl+K), where one or several projects are picked. With no pick it
 * is a plain icon; with one project it carries that project's color, and with
 * several, how many. Its tooltip names the picked projects.
 */
export function ProjectScopeButton({ testId }: { testId: string }) {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectIds } = useProjectScope();
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const commandPaletteOpen = useUIStore((s) => s.commandPaletteOpen);
  const picked = projects.filter((p) => projectIds.includes(p.id));
  const names = [
    ...picked.map((p) => p.name),
    ...(scratchPicked ? [t('sidebar.scratchTitle', 'Quick Chats')] : []),
  ];
  const count = names.length;
  const single = picked.length === 1 && !scratchPicked ? picked[0]! : null;
  const singleColor = single ? single.color || colorFromName(single.name) : null;
  const label =
    count > 0
      ? t('sidebar.projectFilterOf', 'Projects: {{names}}', { names: names.join(', ') })
      : t('sidebar.projectFilterAll', 'Filter projects (all shown)');

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={count > 0 ? 'pressed' : 'muted'}
          size="icon-sm"
          data-testid={testId}
          data-picked-count={count}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={commandPaletteOpen}
          className="relative"
          onClick={() => useUIStore.getState().setCommandPaletteOpen(true)}
        >
          <Filter className="icon-base" />
          {singleColor && (
            <span
              data-testid={`${testId}-color`}
              className="ring-background absolute right-0.5 bottom-0.5 size-2 rounded-[3px] bg-[color:var(--project-dot)] ring-1"
              style={{ '--project-dot': singleColor }}
            />
          )}
          {count > 1 && (
            <span
              data-testid={`${testId}-count`}
              className="bg-primary text-primary-foreground text-4xs absolute -top-1 -right-1 min-w-3.5 rounded-full px-1 leading-3.5 font-medium"
            >
              {count}
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label} · Ctrl+K</TooltipContent>
    </Tooltip>
  );
}
