import {
  BarChart3,
  Check,
  ChevronsUpDown,
  Columns3,
  Factory,
  Folder,
  Inbox,
  Keyboard,
  Layers,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  Plus,
  Settings,
  SlidersHorizontal,
  User,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { OrgSwitcher } from '@/components/OrgSwitcher';
import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { KeyboardShortcutsDialog } from '@/components/sidebar/KeyboardShortcutsDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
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
} from '@/components/ui/sidebar';
import { useAutomationInbox } from '@/data/automations/hooks';
import { useProjects } from '@/data/projects/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { type SwitchableView, useViewSwitch } from '@/hooks/use-view-switch';
import { buildPath } from '@/lib/url';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/stores/auth-store';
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
    id: 'threads',
    icon: MessagesSquare,
    labelKey: 'sidebar.threadsView',
    labelFallback: 'Threads',
  },
  { id: 'grid', icon: LayoutGrid, labelKey: 'sidebar.grid', labelFallback: 'Grid' },
  { id: 'kanban', icon: Columns3, labelKey: 'sidebar.kanbanView', labelFallback: 'Kanban' },
  { id: 'factory', icon: Factory, labelKey: 'sidebar.factory', labelFallback: 'Factory' },
  {
    id: 'inbox',
    icon: Inbox,
    labelKey: 'automationInbox.title',
    labelFallback: 'Automation Inbox',
  },
];

/** The single views opened from the switcher. */
const SINGLE_ITEMS: readonly ViewItem[] = [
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
 * view shows (none picked: all of them), with a search, plus the settings of
 * the one picked project and adding a project. It is a filter, not a place:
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

  const toggle = (id: string) =>
    setProjectIds(
      projectIds.includes(id) ? projectIds.filter((other) => other !== id) : [...projectIds, id],
      { push: true },
    );
  const go = (path: string) => {
    setOpen(false);
    navigate(buildPath(path));
  };
  const name =
    single?.name ??
    (picked.length > 1
      ? t('sidebar.projectsPicked', '{{n}} projects', { n: picked.length })
      : t('sidebar.allProjects', 'All projects'));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SidebarMenuButton
          size="lg"
          data-testid="app-sidebar-project-switcher"
          aria-label={t('sidebar.projectPicker', 'Project')}
        >
          <div className="bg-sidebar-primary text-sidebar-primary-foreground flex aspect-square size-8 items-center justify-center rounded-md">
            {single ? <Folder className="icon-base" /> : <Layers className="icon-base" />}
          </div>
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-medium">{name}</span>
            {activeOrgName && (
              <span className="text-muted-foreground truncate text-xs">{activeOrgName}</span>
            )}
          </div>
          <ChevronsUpDown className="icon-sm ml-auto" />
        </SidebarMenuButton>
      </PopoverTrigger>
      <PopoverContent side="right" align="start" padding="none" className="w-64">
        <Command>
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
                onSelect={() => {
                  setProjectIds([], { push: true });
                  setOpen(false);
                }}
                textSize="xs"
                data-testid="app-sidebar-project-all"
              >
                <PickMark picked={picked.length === 0} />
                <Layers className="icon-sm text-muted-foreground" />
                <span className="flex-1">{t('sidebar.allProjects', 'All projects')}</span>
              </CommandItem>
              {projects.map((p) => (
                <CommandItem
                  key={p.id}
                  value={`${p.name} ${p.path ?? ''}`}
                  onSelect={() => toggle(p.id)}
                  textSize="xs"
                  data-testid={`app-sidebar-project-item-${p.id}`}
                  aria-checked={projectIds.includes(p.id)}
                >
                  <PickMark picked={projectIds.includes(p.id)} />
                  <Folder className="icon-sm" />
                  <span className="flex-1 truncate">{p.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value={t('sidebar.projectSettings', 'Project settings')}
                disabled={!single}
                onSelect={() => single && go(`/projects/${single.id}/settings/general`)}
                textSize="xs"
                data-testid="app-sidebar-project-settings"
              >
                <SlidersHorizontal className="icon-sm" />
                {t('sidebar.projectSettings', 'Project settings')}
              </CommandItem>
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
        </Command>
      </PopoverContent>
    </Popover>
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

/** The user's avatar and menu: profile, keyboard shortcuts, logout. */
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
 * every view, it holds the project selector, the views, the preferences and
 * the user. It collapses to a column of icons (Ctrl+B / Cmd+B)
 * and never hides completely.
 */
export function AppSidebar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <Sidebar collapsible="icon" data-testid="app-sidebar">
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
            <ViewMenu items={SINGLE_ITEMS} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <div className="group-data-[collapsible=icon]:hidden">
              <ActivityPanelButton />
            </div>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={t('settings.title')}
                  data-testid="app-sidebar-preferences"
                  onClick={() => navigate(buildPath('/preferences/general'))}
                >
                  <Settings />
                  <span>{t('settings.title')}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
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
    </Sidebar>
  );
}
