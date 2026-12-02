import {
  BarChart3,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Ellipsis,
  Columns3,
  Factory,
  Folder,
  Inbox,
  Keyboard,
  Layers,
  LogOut,
  MessagesSquare,
  NotebookPen,
  Plus,
  Settings,
  User,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { OrgSwitcher } from '@/components/OrgSwitcher';
import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { KeyboardShortcutsDialog } from '@/components/sidebar/KeyboardShortcutsDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';
import { useAutomationInbox } from '@/data/automations/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { type SwitchableView, useViewSwitch } from '@/hooks/use-view-switch';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
import { useSidebarProjectStore } from '@/stores/sidebar-project-store';
import { useUIStore } from '@/stores/ui-store';

interface ViewItem {
  id: SwitchableView;
  icon: LucideIcon;
  labelKey: string;
  labelFallback: string;
  /** Needs a picked project (workflows are per project). */
  needsProject?: boolean;
}

/** The composed views, in switcher order. */
const COMPOSED_ITEMS: readonly ViewItem[] = [
  {
    id: 'grid',
    icon: MessagesSquare,
    labelKey: 'sidebar.threadsView',
    labelFallback: 'Threads',
  },
  { id: 'kanban', icon: Columns3, labelKey: 'sidebar.kanbanView', labelFallback: 'Kanban' },
  { id: 'factory', icon: Factory, labelKey: 'sidebar.factory', labelFallback: 'Factory' },
  {
    id: 'inbox',
    icon: Inbox,
    labelKey: 'automationInbox.title',
    labelFallback: 'Automation Inbox',
  },
];

/** The single views under More. */
const MORE_ITEMS: readonly ViewItem[] = [
  { id: 'analytics', icon: BarChart3, labelKey: 'sidebar.analytics', labelFallback: 'Analytics' },
  {
    id: 'workflows',
    icon: Workflow,
    labelKey: 'sidebar.workflows',
    labelFallback: 'Workflows',
    needsProject: true,
  },
];

const initials = (name: string | undefined) =>
  name
    ?.split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

/**
 * The project selector at the top of the global sidebar: the projects every
 * view shows (none picked: all of them), with a search, each project's settings
 * (an icon shown on hover), and adding a project. A click picks that choice
 * alone; Shift+click (or Shift+Enter) adds it to the pick or takes it out. It is
 * a filter, not a place:
 * picking never leaves the page. On a scoped view (`/kanban`) the pick is
 * written to its query, as a history entry so back undoes it.
 */
function ProjectSwitcher() {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectIds, setProjectIds } = useProjectScope();
  const picked = projects.filter((p) => projectIds.includes(p.id));
  const single = picked.length === 1 ? picked[0]! : null;
  const navigate = useNavigate();
  const activeOrgName = useAuthStore((s) => s.activeOrgName);
  const [open, setOpen] = useState(false);
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const setScratchPicked = useSidebarProjectStore((s) => s.setScratchPicked);
  const scratchLabel = t('sidebar.scratchTitle', 'Quick Chats');

  const scratchOnly = picked.length === 0 && scratchPicked;

  // cmdk's onSelect carries no event: remember whether Shift was held on the
  // click or key that selects.
  const shiftRef = useRef(false);
  const rememberShift = (e: { shiftKey: boolean }) => {
    shiftRef.current = e.shiftKey;
  };
  const pickProject = (id: string) => {
    if (shiftRef.current) {
      setProjectIds(toggledPick(projectIds, id), { push: true });
      return;
    }
    setScratchPicked(false);
    setProjectIds([id], { push: true });
    setOpen(false);
  };
  const pickScratch = () => {
    if (shiftRef.current) {
      setScratchPicked(!scratchPicked);
      return;
    }
    setScratchPicked(true);
    setProjectIds([], { push: true });
    setOpen(false);
  };
  const go = (path: string) => {
    setOpen(false);
    navigate(buildPath(path));
  };
  const pickAll = () => {
    setScratchPicked(false);
    setProjectIds([], { push: true });
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SidebarMenuButton
          size="lg"
          data-testid="app-sidebar-project-switcher"
          aria-label={t('sidebar.projectPicker', 'Project')}
        >
          <div className="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-md">
            <PickIcon single={single !== null} scratchOnly={scratchOnly} />
          </div>
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-medium">
              <PickName picked={picked} scratchLabel={scratchOnly ? scratchLabel : null} />
            </span>
            {activeOrgName && (
              <span className="text-muted-foreground truncate text-xs">{activeOrgName}</span>
            )}
          </div>
          <ChevronsUpDown className="icon-sm ml-auto" />
        </SidebarMenuButton>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" padding="none" className="w-64">
        <Command onClickCapture={rememberShift} onKeyDownCapture={rememberShift}>
          <CommandInput
            placeholder={t('kanban.searchProject')}
            textSize="xs"
            className="h-9"
            data-testid="app-sidebar-project-search"
          />
          <CommandList>
            <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>
            <CommandGroup>
              <CommandItem
                value={t('sidebar.allProjects', 'All projects')}
                onSelect={pickAll}
                textSize="xs"
                data-testid="app-sidebar-project-all"
              >
                <PickMark picked={picked.length === 0 && !scratchPicked} />
                <Layers className="icon-sm text-muted-foreground" />
                <span className="flex-1">{t('sidebar.allProjects', 'All projects')}</span>
              </CommandItem>
              {projects.map((p) => (
                <ProjectChoice
                  key={p.id}
                  project={p}
                  picked={projectIds.includes(p.id)}
                  onToggle={pickProject}
                  onOpenSettings={go}
                />
              ))}
              {/* The scratch pads, last: a filter of the thread list like a project. */}
              <CommandItem
                value={scratchLabel}
                onSelect={pickScratch}
                textSize="xs"
                data-testid="app-sidebar-project-scratch"
                aria-checked={scratchPicked}
              >
                <PickMark picked={scratchPicked} />
                <NotebookPen className="icon-sm" />
                <span className="flex-1 truncate">{scratchLabel}</span>
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value={t('sidebar.addProject', 'Add project')}
                onSelect={() => go('/new')}
                textSize="xs"
                data-testid="app-sidebar-project-add"
              >
                <Plus className="icon-sm" />
                {t('sidebar.addProject', 'Add project')}
              </CommandItem>
            </CommandGroup>
          </CommandList>
          <p
            className="text-muted-foreground text-2xs border-t px-3 py-1.5"
            data-testid="app-sidebar-project-multi-hint"
          >
            {t('sidebar.projectMultiPickHint', 'Shift+click to pick several projects')}
          </p>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** The pick with `id` added, or removed when it was in it. */
const toggledPick = (projectIds: readonly string[], id: string): string[] =>
  projectIds.includes(id) ? projectIds.filter((other) => other !== id) : [...projectIds, id];

/** The icon of the project selector's button: one project, the quick chats alone, or several. */
function PickIcon({ single, scratchOnly }: { single: boolean; scratchOnly: boolean }) {
  if (single) return <Folder className="icon-base" />;
  if (scratchOnly) return <NotebookPen className="icon-base" />;
  return <Layers className="icon-base" />;
}

/**
 * What the project selector's button names: the quick chats when they alone
 * are picked (`scratchLabel`, null otherwise), the one project, or how many.
 */
function PickName({
  picked,
  scratchLabel,
}: {
  picked: readonly { name: string }[];
  scratchLabel: string | null;
}) {
  const { t } = useTranslation();
  if (scratchLabel !== null) return scratchLabel;
  if (picked.length === 1) return picked[0]!.name;
  if (picked.length > 1) return t('sidebar.projectsPicked', '{{n}} projects', { n: picked.length });
  return t('sidebar.allProjects', 'All projects');
}

/** A project in the project selector: its pick mark, its name and, on hover, its settings. */
function ProjectChoice({
  project: p,
  picked,
  onToggle,
  onOpenSettings,
}: {
  project: { id: string; name: string; path?: string | null };
  picked: boolean;
  onToggle: (id: string) => void;
  /** Opens a path and closes the selector. */
  onOpenSettings: (path: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <CommandItem
      value={`${p.name} ${p.path ?? ''}`}
      onSelect={() => onToggle(p.id)}
      textSize="xs"
      className="group/project"
      data-testid={`app-sidebar-project-item-${p.id}`}
      aria-checked={picked}
    >
      <PickMark picked={picked} />
      <Folder className="icon-sm" />
      <span className="flex-1 truncate">{p.name}</span>
      <Button
        variant="muted"
        size="icon-xs"
        className="invisible shrink-0 group-hover/project:visible group-data-[selected=true]/project:visible focus-visible:visible"
        aria-label={t('sidebar.projectSettingsOf', 'Settings of {{name}}', {
          name: p.name,
        })}
        title={t('sidebar.projectSettings', 'Project settings')}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onOpenSettings(`/projects/${p.id}/settings/general`);
        }}
        data-testid={`app-sidebar-project-settings-${p.id}`}
      >
        <Settings className="icon-sm" />
      </Button>
    </CommandItem>
  );
}
/** The box before a choice of the project selector, checked when it is picked. */
function PickMark({ picked }: { picked: boolean }) {
  return (
    <span
      className={cn(
        'flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
        picked ? 'bg-primary border-primary text-primary-foreground' : 'border-muted-foreground/30',
      )}
    >
      {picked && <Check className="icon-2xs" />}
    </span>
  );
}

function ViewMenu({ items }: { items: readonly ViewItem[] }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const { pendingCount } = useAutomationInbox();
  const { projectId } = useProjectScope();
  return (
    <SidebarMenu>
      {items.map((item) => {
        if (item.needsProject && !projectId) return null;
        const label = t(item.labelKey, item.labelFallback);
        const Icon = item.icon;
        return (
          <SidebarMenuItem key={item.id}>
            <SidebarMenuButton
              isActive={active === item.id}
              aria-current={active === item.id ? 'page' : undefined}
              tooltip={label}
              data-testid={`app-sidebar-view-${item.id}`}
              onClick={() => open(item.id)}
            >
              <Icon />
              <span>{label}</span>
            </SidebarMenuButton>
            {item.id === 'inbox' && pendingCount > 0 && (
              <SidebarMenuBadge data-testid="app-sidebar-inbox-badge">
                {pendingCount > 99 ? '99+' : pendingCount}
              </SidebarMenuBadge>
            )}
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

interface MoreEntry {
  id: SwitchableView;
  icon: LucideIcon;
  label: string;
}

/**
 * The views under More: analytics and, with one project picked, its
 * workflows. The test runner opens from the tool rail (`ToolRail`).
 */
function useMoreEntries(): MoreEntry[] {
  const { t } = useTranslation();
  const { projectId: scopeProjectId } = useProjectScope();
  return MORE_ITEMS.flatMap((item) =>
    item.needsProject && !scopeProjectId
      ? []
      : [{ id: item.id, icon: item.icon, label: t(item.labelKey, item.labelFallback) }],
  );
}

/**
 * More: a sub menu of the less used views. Expanded, it unfolds in place (open
 * while one of its views is shown); folded to icons, it opens beside the
 * sidebar.
 */
function MoreMenu() {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const { state, isMobile } = useSidebar();
  const entries = useMoreEntries();
  const [expanded, setExpanded] = useState(false);
  const label = t('sidebar.more', 'More');
  const anyActive = entries.some((entry) => entry.id === active);

  if (state === 'collapsed' && !isMobile) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                isActive={anyActive}
                tooltip={label}
                data-testid="app-sidebar-more"
              >
                <Ellipsis />
                <span>{label}</span>
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" className="w-48">
              {entries.map((entry) => {
                const Icon = entry.icon;
                return (
                  <DropdownMenuItem
                    key={entry.id}
                    data-testid={`app-sidebar-view-${entry.id}`}
                    onClick={() => open(entry.id)}
                  >
                    <Icon className="icon-sm" />
                    {entry.label}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }

  const isOpen = expanded || anyActive;
  return (
    <SidebarMenu>
      <Collapsible open={isOpen} onOpenChange={setExpanded} className="group/more">
        <SidebarMenuItem>
          <CollapsibleTrigger asChild>
            <SidebarMenuButton
              tooltip={label}
              aria-expanded={isOpen}
              data-testid="app-sidebar-more"
            >
              <Ellipsis />
              <span>{label}</span>
              <ChevronRight className="ml-auto transition-transform group-data-[state=open]/more:rotate-90" />
            </SidebarMenuButton>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SidebarMenuSub>
              {entries.map((entry) => {
                const Icon = entry.icon;
                const isActive = active === entry.id;
                return (
                  <SidebarMenuSubItem key={entry.id}>
                    <SidebarMenuSubButton
                      render={<button type="button" />}
                      isActive={isActive}
                      aria-current={isActive ? 'page' : undefined}
                      data-testid={`app-sidebar-view-${entry.id}`}
                      onClick={() => open(entry.id)}
                      className="w-full"
                    >
                      <Icon />
                      <span>{entry.label}</span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                );
              })}
            </SidebarMenuSub>
          </CollapsibleContent>
        </SidebarMenuItem>
      </Collapsible>
    </SidebarMenu>
  );
}

/** The user's avatar and menu: profile, settings, keyboard shortcuts, logout. */
function UserMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const authUser = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const openShortcuts = useUIStore((s) => s.setKeyboardShortcutsOpen);
  if (!authUser) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton
          size="lg"
          data-testid="app-sidebar-user-menu"
          aria-label={authUser.displayName || authUser.username}
        >
          <Avatar size="sm">
            <AvatarFallback textSize="xs" name={authUser.displayName || undefined}>
              {initials(authUser.displayName) || <User className="icon-sm" />}
            </AvatarFallback>
          </Avatar>
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-medium">{authUser.displayName}</span>
            <span className="text-muted-foreground truncate text-xs">@{authUser.username}</span>
          </div>
          <ChevronsUpDown className="icon-sm ml-auto" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end" className="w-52">
        <DropdownMenuItem
          data-testid="app-sidebar-user-profile"
          onClick={() => navigate(buildPath('/preferences/github'))}
        >
          <User className="icon-sm" />
          {t('settings.profile', 'Profile')}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="app-sidebar-preferences"
          onClick={() => navigate(buildPath('/preferences/general'))}
        >
          <Settings className="icon-sm" />
          {t('settings.title')}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="app-sidebar-user-shortcuts"
          onClick={() => openShortcuts(true)}
        >
          <Keyboard className="icon-sm" />
          {t('shortcuts.title')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="app-sidebar-logout" onClick={logout}>
          <LogOut className="icon-sm" />
          {t('auth.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The global sidebar (openspec `composed-views`): at the window's left edge in
 * every view, it holds the project selector, the views and the user (whose
 * menu opens the preferences). It collapses to a column of icons (Ctrl+B / Cmd+B)
 * and never hides completely.
 */
export function AppSidebar() {
  return (
    // Above the views drawn beside it (single views `z-10`, boards `z-30` in
    // BoardOverlay) and below dialogs and popovers (`z-50`): its resize
    // separator overhangs their left edge and must stay reachable.
    <Sidebar collapsible="icon" data-testid="app-sidebar" className="z-40">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <ProjectSwitcher />
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="group-data-[collapsible=icon]:hidden">
          <OrgSwitcher />
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <ViewMenu items={COMPOSED_ITEMS} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <MoreMenu />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <div className="group-data-[collapsible=icon]:hidden">
              <ActivityPanelButton />
            </div>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <UserMenu />
          </SidebarMenuItem>
        </SidebarMenu>
        <KeyboardShortcutsDialog />
      </SidebarFooter>
      {/* The separator at its right edge: drag to resize, click to fold to icons. */}
      <SidebarRail data-testid="app-sidebar-rail" />
    </Sidebar>
  );
}
