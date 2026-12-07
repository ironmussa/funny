import type { Project } from '@funny/shared';
import { findTextSearchMatches, normalizeSearchText } from '@funny/shared/lib/text-search';
import { Check, FolderOpen, Layers, NotebookPen, Plus, Settings } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { settingsItems, settingsLabelKeys } from '@/components/settings/items';
import { Button } from '@/components/ui/button';
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandSeparator,
  CommandItem,
} from '@/components/ui/command';
import { EmptyState } from '@/components/ui/empty-state';
import { colorFromName } from '@/components/ui/project-chip';
import { upsertProjects } from '@/data/projects/loaders';
import { useProjectPick } from '@/hooks/use-project-pick';
import { useProjectSearch } from '@/hooks/use-project-search';
import { createClientLogger } from '@/lib/client-logger';
import { metric } from '@/lib/telemetry';
import { buildPath } from '@/lib/url';
import { useAuthStore } from '@/stores/auth-store';
import { useProjectStore } from '@/stores/project-store';

const log = createClientLogger('command-palette');

const PROMPT_EDITOR_SELECTOR = '[data-testid="prompt-editor"]';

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

/** Manual filter for projects + settings. cmdk would mount one DOM node per
 * project (thousands for some users) just to hide most of them; this keeps
 * the rendered set capped and ranked. Settings are filtered against both
 * the english label and the translated string for es/pt searchability. */
function useFilteredCommandItems(
  projects: ProjectEntry[],
  search: string,
  t: (key: string) => string,
  hasActiveProject: boolean,
) {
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

  const displaySettings = useMemo(() => {
    // Settings items are per-project; they navigate to the active project's
    // settings. With no active project there's nothing to configure, so hide
    // them. (Instance-wide settings live in Preferences, opened via the gear.)
    if (!hasActiveProject) return [];
    if (!searchLower) return settingsItems;
    return settingsItems.filter((item) => {
      const label = normalizeSearchText(item.label);
      const translated = normalizeSearchText(t(settingsLabelKeys[item.id] ?? item.label));
      return label.includes(searchLower) || translated.includes(searchLower);
    });
  }, [searchLower, t, hasActiveProject]);

  const hasNoResults =
    !!searchLower && displayProjects.length === 0 && displaySettings.length === 0;

  return { displayProjects, displaySettings, hasNoResults, searchLower };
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
        settings_count: settingsItems.length,
      });
      metric('palette.open.commit_ms', Math.round(commitMs), { type: 'gauge' });
      metric('palette.open.paint_ms', Math.round(paintMs), { type: 'gauge' });
      w.__paletteOpenTs = undefined;
    });
  }, [open, projectCount]);
}

function CommandPaletteContent({ open, onOpenChange }: CommandPaletteProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
  const navigatedRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const { projects, loading, error } = useProjectSearch(open, search, activeOrgId);
  const {
    displayProjects,
    displaySettings,
    hasNoResults: noFiltered,
    searchLower,
  } = useFilteredCommandItems(projects, search, t, !!selectedProjectId);

  // cmdk uses scrollIntoView({block:"nearest"}), which leaves the first
  // matched item partially clipped under the input when filtering. Reset
  // scroll to top whenever the search changes so the top match is fully visible.
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [search]);

  usePaletteOpenTiming(open, projects.length);

  const palettePick = usePalettePick(projects, onOpenChange);
  const go = (path: string) => {
    onOpenChange(false);
    navigate(buildPath(path));
  };
  const { shown, showProjects, selection } = usePaletteChoices(
    t,
    searchLower,
    displayProjects,
    displaySettings,
  );

  // Prevent Radix from restoring focus to the previously-focused element
  // after a navigation action (project/settings select). Instead, manually
  // focus the prompt editor once it has been mounted by React + TipTap.
  //
  // Radix Dialog has two focus-restoration paths:
  //   1. onCloseAutoFocus — we prevent the default here
  //   2. FocusScope cleanup on unmount — runs after onCloseAutoFocus
  // A single rAF isn't enough because the FocusScope cleanup steals
  // focus back after our initial focus call. We schedule multiple
  // attempts so the last one wins after all Radix teardown is complete.
  const handleCloseAutoFocus = useCallback((e: Event) => {
    // The dialog stays mounted between opens now, so clear the query here
    // (fires after the close animation, so no unfiltered flash) to start
    // each open fresh.
    setSearch('');

    if (navigatedRef.current) {
      e.preventDefault();
      navigatedRef.current = false;

      const focusEditor = () => {
        const editor = document.querySelector<HTMLElement>(PROMPT_EDITOR_SELECTOR);
        editor?.focus();
      };

      // Immediate attempt (for fast renders)
      requestAnimationFrame(focusEditor);
      // Delayed attempt to beat FocusScope cleanup + animation teardown
      setTimeout(focusEditor, 50);
      setTimeout(focusEditor, 150);
    }
  }, []);

  const handleSettingsSelect = (itemId: string) => {
    // Settings are per-project. The group is hidden when no project is active,
    // so selectedProjectId is set here; route-sync opens the settings panel
    // from the URL (mirrors the project kebab → Settings entry point).
    if (!selectedProjectId) return;
    navigatedRef.current = true;
    onOpenChange(false);

    setTimeout(() => {
      navigate(buildPath(`/projects/${selectedProjectId}/settings/${itemId}`));
    }, 150);
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={handleCloseAutoFocus}
      shouldFilter={false}
      value={selection.value}
      onValueChange={selection.onValueChange}
      onClickCapture={palettePick.rememberShift}
      onKeyDownCapture={palettePick.rememberShift}
    >
      <CommandInput
        data-testid="command-palette-search"
        placeholder={t('commandPalette.searchPlaceholder')}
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
          go={go}
        />
        {!loading && !error && !searchLower && displayProjects.length === 0 && (
          <EmptyState padding="md" fill={false} inset="sm" title={t('commandPalette.noProjects')} />
        )}
        {showProjects && displaySettings.length > 0 && <CommandSeparator />}
        {displaySettings.length > 0 && (
          <CommandGroup heading={t('commandPalette.settings')}>
            {displaySettings.map((item) => {
              const Icon = item.icon;
              return (
                <CommandItem
                  key={item.id}
                  data-testid={`command-palette-settings-${item.id}`}
                  value={item.label}
                  onSelect={() => handleSettingsSelect(item.id)}
                >
                  <Icon className="icon-base" />
                  <span>{t(settingsLabelKeys[item.id] ?? item.label)}</span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        )}
      </CommandList>
      <p
        className="text-muted-foreground text-2xs border-t px-3 py-1.5"
        data-testid="command-palette-multi-hint"
      >
        {t('sidebar.projectMultiPickHint', 'Shift+click to pick several projects')}
      </p>
    </CommandDialog>
  );
}

/** Which project choices are shown, and the highlighted item among all the items. */
function usePaletteChoices(
  t: (key: string, fallback: string) => string,
  searchLower: string,
  projects: ProjectEntry[],
  settings: ReadonlyArray<{ label: string }>,
) {
  const shown = projectChoicesShown(t, searchLower);
  const showProjects = shown.showAll || projects.length > 0 || shown.showScratch;
  const selection = useFirstItemSelection(
    paletteItemValues(shown, showProjects, projects, settings),
  );
  return { shown, showProjects, selection };
}

/** The values of the palette's items, in the order they are rendered. */
function paletteItemValues(
  shown: ShownChoices,
  showProjects: boolean,
  projects: ProjectEntry[],
  settings: ReadonlyArray<{ label: string }>,
): string[] {
  const values: string[] = [];
  if (showProjects) {
    if (shown.showAll) values.push(shown.allLabel);
    for (const p of projects) values.push(projectItemValue(p));
    if (shown.showScratch) values.push(shown.scratchLabel);
  }
  if (shown.showAdd) values.push(shown.addLabel);
  for (const item of settings) values.push(item.label);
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
  const addLabel = t('sidebar.addProject', 'Add project');
  const scratchLabel = t('sidebar.scratchTitle', 'Quick Chats');
  const matches = (label: string) =>
    !searchLower || normalizeSearchText(label).includes(searchLower);
  return {
    allLabel,
    addLabel,
    scratchLabel,
    showAll: matches(allLabel),
    showScratch: matches(scratchLabel),
    showAdd: matches(addLabel),
  };
}

type ShownChoices = ReturnType<typeof projectChoicesShown>;

/**
 * Ctrl+K is another presentation of the global sidebar's project selector:
 * the same pick (useProjectPick) over the same project scope, so a pick here
 * shows there at once. A pick of one closes the palette; Shift adds to the
 * pick and keeps it open, as in the selector.
 */
function usePalettePick(projects: ProjectEntry[], onOpenChange: (open: boolean) => void) {
  const pick = useProjectPick();
  const shiftRef = useRef(false);
  const closeUnlessSeveral = () => {
    if (!shiftRef.current) onOpenChange(false);
  };
  return {
    pick,
    rememberShift: (e: { shiftKey: boolean }) => {
      shiftRef.current = e.shiftKey;
    },
    selectProject: (projectId: string) => {
      rememberSelectedProject(projects, projectId);
      pick.pickProject(projectId, shiftRef.current);
      closeUnlessSeveral();
    },
    selectScratch: () => {
      pick.pickScratch(shiftRef.current);
      closeUnlessSeveral();
    },
    selectAll: () => {
      pick.pickAll();
      onOpenChange(false);
    },
  };
}

/** The palette's project choices: all projects, each project, the quick chats, and add project. */
function PaletteProjectGroups({
  projects,
  shown,
  showProjects,
  palettePick,
  go,
}: {
  projects: ProjectEntry[];
  shown: ShownChoices;
  showProjects: boolean;
  palettePick: ReturnType<typeof usePalettePick>;
  go: (path: string) => void;
}) {
  const { t } = useTranslation();
  const { pick } = palettePick;
  const allPicked = pick.projectIds.length === 0 && !pick.scratchPicked;
  return (
    <>
      {showProjects && (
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
              className="group/project"
            >
              <PickMark picked={pick.projectIds.includes(project.id)} />
              <FolderOpen
                className="icon-base shrink-0 text-[color:var(--project-icon-color)]"
                style={{ '--project-icon-color': project.color || colorFromName(project.name) }}
              />
              {/* The name, then the rest of the project's info on the same line. */}
              <div className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="max-w-[60%] shrink-0 truncate">{project.name}</span>
                <span className="text-muted-foreground min-w-0 truncate text-xs">
                  {project.path}
                </span>
              </div>
              <Button
                variant="muted"
                size="icon-xs"
                className="invisible shrink-0 group-hover/project:visible group-data-[selected=true]/project:visible focus-visible:visible"
                aria-label={t('sidebar.projectSettingsOf', 'Settings of {{name}}', {
                  name: project.name,
                })}
                title={t('sidebar.projectSettings', 'Project settings')}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  go(`/projects/${project.id}/settings/general`);
                }}
                data-testid={`command-palette-project-settings-${project.id}`}
              >
                <Settings className="icon-sm" />
              </Button>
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
      )}
      {shown.showAdd && (
        <CommandGroup>
          <CommandItem
            data-testid="command-palette-project-add"
            value={shown.addLabel}
            onSelect={() => go('/new')}
          >
            <Plus className="icon-base shrink-0" />
            <span className="truncate">{shown.addLabel}</span>
          </CommandItem>
        </CommandGroup>
      )}
    </>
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
    <span className="bg-primary border-primary text-primary-foreground flex size-3.5 shrink-0 items-center justify-center rounded-sm border">
      {picked && <Check className="icon-2xs" />}
    </span>
  );
}
