import type { Project } from '@funny/shared';
import { findTextSearchMatches, normalizeSearchText } from '@funny/shared/lib/text-search';
import { Check, FolderOpen, Layers, NotebookPen } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandItem,
} from '@/components/ui/command';
import { EmptyState } from '@/components/ui/empty-state';
import { colorFromName } from '@/components/ui/project-chip';
import { upsertProjects } from '@/data/projects/loaders';
import { useProjectPick } from '@/hooks/use-project-pick';
import { useProjectScope } from '@/hooks/use-project-scope';
import { useProjectSearch } from '@/hooks/use-project-search';
import { useStableCallback } from '@/hooks/use-stable-callback';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';

const log = createClientLogger('command-palette');

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  // Always render so Radix owns the mount/unmount and can play its open/close
  // (zoom + fade) animation. An `if (!open) return null` guard here would
  // unmount the <Dialog> synchronously and kill the exit animation. The heavy
  // project DOM nodes are still only mounted by Radix while the dialog is open.
  return <CommandPaletteContent open={open} onOpenChange={onOpenChange} />;
}

type ProjectEntry = Project;

/** Manual filter for the projects. cmdk would mount one DOM node per project
 * (thousands for some users) just to hide most of them; this keeps the
 * rendered set capped and ranked. */
function useFilteredProjects(projects: ProjectEntry[], search: string) {
  const searchLower = normalizeSearchText(search.trim());
  const displayProjects = useMemo(() => {
    if (!searchLower) return projects.slice(0, 50);
    const scored: Array<{ p: ProjectEntry; rank: number; pos: number }> = [];
    for (const p of projects) {
      const nameIdx = findTextSearchMatches(p.name, searchLower)[0]?.start ?? -1;
      const pathIdx = findTextSearchMatches(p.path, searchLower)[0]?.start ?? -1;
      if (nameIdx === -1 && pathIdx === -1) continue;
      const rank = nameIdx !== -1 ? 0 : 1;
      const pos = nameIdx !== -1 ? nameIdx : pathIdx;
      scored.push({ p, rank, pos });
    }
    scored.sort((a, b) => a.rank - b.rank || a.pos - b.pos);
    return scored.slice(0, 50).map((s) => s.p);
  }, [projects, searchLower]);

  return {
    displayProjects,
    hasNoResults: !!searchLower && displayProjects.length === 0,
    searchLower,
  };
}

/** Records commit→paint latency relative to `window.__paletteOpenTs`, the
 * timestamp the keyboard handler stamps when ⌘K is pressed. Sends one
 * gauge per open. */
function usePaletteOpenTiming(open: boolean, projectCount: number) {
  useEffect(() => {
    if (!open) return;
    // SAFETY: `__paletteOpenTs` is only ever set by use-global-shortcuts.ts to
    // `performance.now()` (a number) or cleared to undefined below.
    const w = window as { __paletteOpenTs?: number };
    const t0 = w.__paletteOpenTs;
    if (t0 == null) return;
    const commitMs = performance.now() - t0;
    requestAnimationFrame(() => {
      const paintMs = performance.now() - t0;
      log.info('palette.open_timing', {
        commit_ms: Math.round(commitMs),
        paint_ms: Math.round(paintMs),
        project_count: projectCount,
      });
      metric('palette.open.commit_ms', Math.round(commitMs), { unit: 'ms', type: 'gauge' });
      metric('palette.open.paint_ms', Math.round(paintMs), { unit: 'ms', type: 'gauge' });
      w.__paletteOpenTs = undefined;
    });
  }, [open, projectCount]);
}

function CommandPaletteContent({ open, onOpenChange }: CommandPaletteProps) {
  const { t } = useTranslation();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const listRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const { projects, loading, error } = useProjectSearch(open, search, activeOrgId);
  const {
    displayProjects,
    hasNoResults: noFiltered,
    searchLower,
  } = useFilteredProjects(projects, search);

  // cmdk uses scrollIntoView({block:"nearest"}), which leaves the first
  // matched item partially clipped under the input when filtering. Reset
  // scroll to top whenever the search changes so the top match is fully visible.
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [search]);

  usePaletteOpenTiming(open, projects.length);

  const palettePick = usePalettePick(open, projects, onOpenChange);
  const { shown, showProjects, selection } = usePaletteChoices(t, searchLower, displayProjects);
  const pickedCount = palettePick.pick.projectIds.length + (palettePick.pick.scratchPicked ? 1 : 0);

  // The dialog stays mounted between opens, so clear the query once it has
  // closed (after the close animation, so no unfiltered flash): each open
  // starts fresh.
  const handleCloseAutoFocus = useCallback(() => setSearch(''), []);

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={handleCloseAutoFocus}
      shouldFilter={false}
      value={selection.value}
      onValueChange={selection.onValueChange}
    >
      <CommandInput
        data-testid="command-palette-search"
        placeholder={t('commandPalette.filterPlaceholder', 'Filter projects…')}
        value={search}
        onValueChange={setSearch}
      />
      <CommandList ref={listRef}>
        <PaletteSearchStatus
          loading={loading}
          error={error}
          hasNoResults={noFiltered && !shown.showAll && !shown.showScratch}
        />
        <PaletteProjectGroups
          projects={displayProjects}
          shown={shown}
          showProjects={showProjects}
          palettePick={palettePick}
        />
        {!loading && !error && !searchLower && displayProjects.length === 0 && (
          <EmptyState padding="md" fill={false} inset="sm" title={t('commandPalette.noProjects')} />
        )}
      </CommandList>
      <div className="text-muted-foreground text-2xs flex items-center gap-2 border-t px-3 py-1.5">
        <span data-testid="command-palette-picked-count">
          {pickedCount > 0
            ? t('commandPalette.pickedCount', '{{n}} selected', { n: pickedCount })
            : t('sidebar.allProjects', 'All projects')}
        </span>
        {pickedCount > 0 && (
          <Button
            variant="link"
            size="inline"
            data-testid="command-palette-clear"
            onClick={palettePick.selectAll}
          >
            {t('commandPalette.clearPick', 'Clear')}
          </Button>
        )}
      </div>
    </CommandDialog>
  );
}

/** Which project choices are shown, and the highlighted item among all the items. */
function usePaletteChoices(
  t: (key: string, fallback: string) => string,
  searchLower: string,
  projects: ProjectEntry[],
) {
  const shown = projectChoicesShown(t, searchLower);
  const showProjects = shown.showAll || projects.length > 0 || shown.showScratch;
  const selection = useFirstItemSelection(paletteItemValues(shown, showProjects, projects));
  return { shown, showProjects, selection };
}

/** The values of the palette's items, in the order they are rendered. */
function paletteItemValues(
  shown: ShownChoices,
  showProjects: boolean,
  projects: ProjectEntry[],
): string[] {
  const values: string[] = [];
  if (showProjects) {
    if (shown.showAll) values.push(shown.allLabel);
    for (const p of projects) values.push(projectItemValue(p));
    if (shown.showScratch) values.push(shown.scratchLabel);
  }
  // cmdk trims item values before comparing them with the selected value.
  return values.map((v) => v.trim());
}

function projectItemValue(project: ProjectEntry) {
  return `${project.name} ${project.path}`;
}

/**
 * The highlighted item, reset to the first one whenever the rendered items
 * change. cmdk only selects the first item when the search changes, but the
 * projects arrive from the server after a debounce, so its selection pointed
 * at an item that was gone and the palette opened a filter with nothing
 * highlighted (Enter did nothing). Arrow keys and hover still move it.
 */
function useFirstItemSelection(values: string[]) {
  const itemsKey = values.join('\n');
  // The choice is kept with the items it was made among, so a new list of
  // items falls back to its first one without a state reset during render.
  const [chosen, setChosen] = useState<{ value: string; itemsKey: string } | null>(null);
  const value =
    chosen && chosen.itemsKey === itemsKey && values.includes(chosen.value)
      ? chosen.value
      : (values[0] ?? '');
  return {
    value,
    onValueChange: (next: string) => setChosen({ value: next, itemsKey }),
  };
}

/** The labels of the palette's fixed project choices, and which of them match the search. */
function projectChoicesShown(t: (key: string, fallback: string) => string, searchLower: string) {
  const allLabel = t('sidebar.allProjects', 'All projects');
  const scratchLabel = t('sidebar.scratchTitle', 'Quick Chats');
  const matches = (label: string) =>
    !searchLower || normalizeSearchText(label).includes(searchLower);
  return {
    allLabel,
    scratchLabel,
    showAll: matches(allLabel),
    showScratch: matches(scratchLabel),
  };
}

type ShownChoices = ReturnType<typeof projectChoicesShown>;

/** The palette's pick while it is open: the projects and whether the quick chats are in it. */
interface DraftPick {
  projectIds: readonly string[];
  scratchPicked: boolean;
}

/** The pick with `id` added, or removed when it was in it. */
const toggled = (projectIds: readonly string[], id: string): string[] =>
  projectIds.includes(id) ? projectIds.filter((other) => other !== id) : [...projectIds, id];

const samePick = (a: DraftPick, b: DraftPick) =>
  a.scratchPicked === b.scratchPicked &&
  a.projectIds.length === b.projectIds.length &&
  a.projectIds.every((id, i) => b.projectIds[i] === id);

/**
 * Ctrl+K is the project filter: the same pick (useProjectPick) as the filter
 * button in each view's header, over the same project scope. A choice adds or
 * removes one project and keeps the palette open, so several are picked in
 * one go; "All projects" clears the pick and closes it.
 *
 * The choices make a draft, applied once when the palette closes (Escape, a
 * click outside, Ctrl+K, "All projects", Clear). Applying each choice at once
 * mounted and unmounted the views' columns behind the palette, and a prompt
 * that mounted took the caret: the next Enter, meant for the palette, sent it.
 */
function usePalettePick(
  open: boolean,
  projects: ProjectEntry[],
  onOpenChange: (open: boolean) => void,
) {
  const live = useProjectPick();
  const { setProjectIds } = useProjectScope();
  const [draft, setDraftState] = useState<DraftPick | null>(null);
  // The same draft, readable at once: "All projects" changes it and closes
  // the palette in one event, before a render.
  const draftRef = useRef<DraftPick | null>(null);
  const setDraft = (next: DraftPick | null) => {
    draftRef.current = next;
    setDraftState(next);
  };
  const pick: DraftPick = draft ?? {
    projectIds: live.projectIds,
    scratchPicked: live.scratchPicked,
  };

  // Commit when the palette closes or unmounts (OverlayDialogs unmounts it
  // on close); the next open starts from the applied pick.
  const commit = useStableCallback(() => {
    const draft = draftRef.current;
    draftRef.current = null;
    setDraftState(null);
    if (!draft || samePick(draft, live)) return;
    log.info('palette.pick_applied', {
      projects: draft.projectIds.length,
      scratch: draft.scratchPicked,
    });
    useSidebarProjectStore.getState().setScratchPicked(draft.scratchPicked);
    setProjectIds(draft.projectIds, { push: true });
  });
  useEffect(() => {
    if (!open) return;
    return commit;
  }, [open, commit]);

  return {
    pick,
    selectProject: (projectId: string) => {
      rememberSelectedProject(projects, projectId);
      setDraft({ ...pick, projectIds: toggled(pick.projectIds, projectId) });
    },
    selectScratch: () => setDraft({ ...pick, scratchPicked: !pick.scratchPicked }),
    selectAll: () => {
      setDraft({ projectIds: [], scratchPicked: false });
      onOpenChange(false);
    },
  };
}

/** The palette's project choices: all projects, each project and the quick chats. */
function PaletteProjectGroups({
  projects,
  shown,
  showProjects,
  palettePick,
}: {
  projects: ProjectEntry[];
  shown: ShownChoices;
  showProjects: boolean;
  palettePick: ReturnType<typeof usePalettePick>;
}) {
  const { t } = useTranslation();
  const { pick } = palettePick;
  const allPicked = pick.projectIds.length === 0 && !pick.scratchPicked;
  if (!showProjects) return null;
  return (
    <CommandGroup heading={t('commandPalette.projects')}>
      {shown.showAll && (
        <CommandItem
          data-testid="command-palette-project-all"
          value={shown.allLabel}
          onSelect={palettePick.selectAll}
          aria-checked={allPicked}
        >
          <PickMark picked={allPicked} />
          <Layers className="icon-base shrink-0" />
          <span className="truncate">{shown.allLabel}</span>
        </CommandItem>
      )}
      {projects.map((project) => (
        <CommandItem
          key={project.id}
          data-testid={`command-palette-project-${project.id}`}
          value={projectItemValue(project)}
          onSelect={() => palettePick.selectProject(project.id)}
          aria-checked={pick.projectIds.includes(project.id)}
        >
          <PickMark picked={pick.projectIds.includes(project.id)} />
          <FolderOpen
            className="icon-base shrink-0 text-[color:var(--project-icon-color)]"
            style={{ '--project-icon-color': project.color || colorFromName(project.name) }}
          />
          {/* The name, then the rest of the project's info on the same line. */}
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="max-w-[60%] shrink-0 truncate">{project.name}</span>
            <span className="text-muted-foreground min-w-0 truncate text-xs">{project.path}</span>
          </div>
        </CommandItem>
      ))}
      {shown.showScratch && (
        <CommandItem
          data-testid="command-palette-project-scratch"
          value={shown.scratchLabel}
          onSelect={palettePick.selectScratch}
          aria-checked={pick.scratchPicked}
        >
          <PickMark picked={pick.scratchPicked} />
          <NotebookPen className="icon-base shrink-0" />
          <span className="truncate">{shown.scratchLabel}</span>
        </CommandItem>
      )}
    </CommandGroup>
  );
}

function rememberSelectedProject(projects: ProjectEntry[], projectId: string) {
  const project = projects.find((p) => p.id === projectId);
  if (project) upsertProjects([project]);
}

function PaletteSearchStatus({
  loading,
  error,
  hasNoResults,
}: {
  loading: boolean;
  error: string | null;
  hasNoResults: boolean;
}) {
  const { t } = useTranslation();
  if (loading) return <EmptyState padding="md" fill={false} title={t('common.loading')} />;
  if (error) return <EmptyState padding="md" fill={false} title={error} />;
  if (hasNoResults)
    return <EmptyState padding="md" fill={false} title={t('commandPalette.noResults')} />;
  return null;
}

/** The box before a project choice, checked when it is picked. */
function PickMark({ picked }: { picked: boolean }) {
  return (
    <span
      className={cn(
        'flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
        picked ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground',
      )}
    >
      {picked && <Check className="icon-2xs" />}
    </span>
  );
}
