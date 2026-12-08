import {
  BarChart3,
  ClipboardList,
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
  Settings,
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
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { colorFromName, contrastText } from '@/components/ui/project-chip';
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
    id: 'artifacts',
    icon: ClipboardList,
    labelKey: 'sidebar.artifacts',
    labelFallback: 'Artifacts',
  },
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
 * The project selector at the top of the global sidebar: names the projects
 * every view shows (none picked: all of them). A click opens the command
 * palette (the same window as Ctrl+K), where the pick is made, each project's
 * settings open and a project is added.
 */
function ProjectSwitcher() {
  const { t } = useTranslation();
  const projects = useProjects();
  const { projectIds } = useProjectScope();
  const scratchPicked = useSidebarProjectStore((s) => s.scratchPicked);
  const picked = projects.filter((p) => projectIds.includes(p.id));
  const single = picked.length === 1 ? picked[0]! : null;
  const activeOrgName = useAuthStore((s) => s.activeOrgName);
  const commandPaletteOpen = useUIStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen);
  const scratchLabel = t('sidebar.scratchTitle', 'Quick Chats');

  const scratchOnly = picked.length === 0 && scratchPicked;
  // One project picked: its icon takes the project's color, so projects tell apart at a glance.
  const singleColor = single ? single.color || colorFromName(single.name) : null;

  return (
    <SidebarMenuButton
      size="lg"
      data-testid="app-sidebar-project-switcher"
      aria-label={t('sidebar.projectPicker', 'Project')}
      aria-haspopup="dialog"
      aria-expanded={commandPaletteOpen}
      onClick={() => setCommandPaletteOpen(true)}
    >
      <div
        data-testid="app-sidebar-project-switcher-icon"
        className={cn(
          'flex aspect-square size-8 items-center justify-center rounded-md',
          singleColor
            ? 'bg-[color:var(--project-icon-bg)] text-[color:var(--project-icon-fg)]'
            : 'bg-sidebar-primary text-sidebar-primary-foreground',
        )}
        style={
          singleColor
            ? {
                '--project-icon-bg': singleColor,
                '--project-icon-fg': contrastText(singleColor),
              }
            : undefined
        }
      >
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
  );
}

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
