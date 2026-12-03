import type { Project } from '@funny/shared';
import { findTextSearchMatches, normalizeSearchText } from '@funny/shared/lib/text-search';
import { FolderOpen, Layers, NotebookPen } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PickMark } from '@/components/app-sidebar/AppSidebar';
import { settingsItems, settingsLabelKeys } from '@/components/settings/items';
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandSeparator,
  CommandItem,
} from '@/components/ui/command';
import { EmptyState } from '@/components/ui/empty-state';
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

  // Ctrl+K is another presentation of the global sidebar's project selector:
  // the same pick (useProjectPick) over the same project scope, so a pick here
  // shows there at once. A pick of one closes the palette; Shift adds to the
  // pick and keeps it open, as in the selector.
  const pick = useProjectPick();
  const shiftRef = useRef(false);
  const rememberShift = (e: { shiftKey: boolean }) => {
    shiftRef.current = e.shiftKey;
  };
  const closeUnlessSeveral = () => {
    if (!shiftRef.current) onOpenChange(false);
  };
  const handleProjectSelect = (projectId: string) => {
    rememberSelectedProject(projects, projectId);
    pick.pickProject(projectId, shiftRef.current);
    closeUnlessSeveral();
  };
  const handleScratchSelect = () => {
    pick.pickScratch(shiftRef.current);
    closeUnlessSeveral();
  };
  const handleAllSelect = () => {
    pick.pickAll();
    onOpenChange(false);
  };
  const allLabel = t('sidebar.allProjects', 'All projects');
  const scratchLabel = t('sidebar.scratchTitle', 'Quick Chats');
  const matches = (label: string) =>
    !searchLower || normalizeSearchText(label).includes(searchLower);
  const showAll = matches(allLabel);
  const showScratch = matches(scratchLabel);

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
      onClickCapture={rememberShift}
      onKeyDownCapture={rememberShift}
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
          hasNoResults={noFiltered && !showAll && !showScratch}
        />
        {(showAll || displayProjects.length > 0 || showScratch) && (
          <CommandGroup heading={t('commandPalette.projects')}>
            {showAll && (
              <CommandItem
                data-testid="command-palette-project-all"
                value={allLabel}
                onSelect={handleAllSelect}
                aria-checked={pick.projectIds.length === 0 && !pick.scratchPicked}
              >
                <PickMark picked={pick.projectIds.length === 0 && !pick.scratchPicked} />
                <Layers className="icon-base shrink-0" />
                <span className="truncate">{allLabel}</span>
              </CommandItem>
            )}
            {displayProjects.map((project) => (
              <CommandItem
                key={project.id}
                data-testid={`command-palette-project-${project.id}`}
                value={`${project.name} ${project.path}`}
                onSelect={() => handleProjectSelect(project.id)}
                aria-checked={pick.projectIds.includes(project.id)}
              >
                <PickMark picked={pick.projectIds.includes(project.id)} />
                <FolderOpen className="icon-base shrink-0" />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate">{project.name}</span>
                  <span className="text-muted-foreground truncate text-xs">{project.path}</span>
                </div>
              </CommandItem>
            ))}
            {showScratch && (
              <CommandItem
                data-testid="command-palette-project-scratch"
                value={scratchLabel}
                onSelect={handleScratchSelect}
                aria-checked={pick.scratchPicked}
              >
                <PickMark picked={pick.scratchPicked} />
                <NotebookPen className="icon-base shrink-0" />
                <span className="truncate">{scratchLabel}</span>
              </CommandItem>
            )}
          </CommandGroup>
        )}
        {!loading && !error && !searchLower && displayProjects.length === 0 && (
          <EmptyState padding="md" fill={false} inset="sm" title={t('commandPalette.noProjects')} />
        )}
        {(showAll || displayProjects.length > 0 || showScratch) && displaySettings.length > 0 && (
          <CommandSeparator />
        )}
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
    </CommandDialog>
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
