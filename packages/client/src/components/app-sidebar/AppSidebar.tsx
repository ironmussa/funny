import {
  BarChart3,
  BookOpenCheck,
  ClipboardList,
  ChevronsUpDown,
  Columns3,
  Factory,
  FolderCog,
  Inbox,
  Keyboard,
  LogOut,
  MessagesSquare,
  MoreHorizontal,
  Settings,
  User,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PaneToggles } from '@/components/app-sidebar/PaneToggles';
import { ProjectSettingsDialog } from '@/components/app-sidebar/ProjectSettingsDialog';
import { OrgSwitcher } from '@/components/OrgSwitcher';
import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { KeyboardShortcutsDialog } from '@/components/sidebar/KeyboardShortcutsDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
  SidebarRail,
} from '@/components/ui/sidebar';
import { useAutomationInbox } from '@/data/automations/hooks';
import { useProjectScope } from '@/hooks/use-project-scope';
import { type SwitchableView, useViewSwitch } from '@/hooks/use-view-switch';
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

/**
 * The primary views, in switcher order: the composed ones and, with one project
 * picked, its workflows. The test runner opens from the workbench's launcher
 * (`ToolLauncher`).
 */
const PRIMARY_VIEW_ITEMS: readonly ViewItem[] = [
  {
    id: 'grid',
    icon: MessagesSquare,
    labelKey: 'sidebar.threadsView',
    labelFallback: 'Threads',
  },
  { id: 'kanban', icon: Columns3, labelKey: 'sidebar.kanbanView', labelFallback: 'Kanban' },
  { id: 'factory', icon: Factory, labelKey: 'sidebar.factory', labelFallback: 'Factory' },
  {
    id: 'workflows',
    icon: Workflow,
    labelKey: 'sidebar.workflows',
    labelFallback: 'Workflows',
    needsProject: true,
  },
];

/** The automations' inbox: in the bar while it has something pending, in the "More" menu otherwise. */
const INBOX_ITEM: ViewItem = {
  id: 'inbox',
  icon: Inbox,
  labelKey: 'automationInbox.title',
  labelFallback: 'Automation Inbox',
};

/** The views opened now and then, listed in the "More" menu. */
const MORE_VIEW_ITEMS: readonly ViewItem[] = [
  { id: 'analytics', icon: BarChart3, labelKey: 'sidebar.analytics', labelFallback: 'Analytics' },
  {
    id: 'artifacts',
    icon: ClipboardList,
    labelKey: 'sidebar.artifacts',
    labelFallback: 'Artifacts',
  },
  {
    id: 'code-tours',
    icon: BookOpenCheck,
    labelKey: 'sidebar.codeTours',
    labelFallback: 'Code Tours',
  },
];

const initials = (name: string | undefined) =>
  name
    ?.split(' ')
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

/** A view's button in the bar, with the count of what waits in it. */
function ViewButton({ item, pending = 0 }: { item: ViewItem; pending?: number }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const label = t(item.labelKey, item.labelFallback);
  const Icon = item.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        variant="muted"
        isActive={active === item.id}
        aria-current={active === item.id ? 'page' : undefined}
        tooltip={label}
        data-testid={`app-sidebar-view-${item.id}`}
        onClick={() => open(item.id)}
      >
        <Icon />
        <span>{label}</span>
      </SidebarMenuButton>
      {pending > 0 && (
        <SidebarMenuBadge data-testid={`app-sidebar-${item.id}-badge`}>
          {pending > 99 ? '99+' : pending}
        </SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  );
}

function PrimaryViews() {
  const { projectId } = useProjectScope();
  return (
    <SidebarMenu>
      {PRIMARY_VIEW_ITEMS.map((item) =>
        item.needsProject && !projectId ? null : <ViewButton key={item.id} item={item} />,
      )}
    </SidebarMenu>
  );
}

/** The menu of the views that have no button of their own. Marked while one of them is open. */
function MoreViewsMenu({ items }: { items: readonly ViewItem[] }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const label = t('sidebar.more', 'More');
  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <SidebarMenuButton
            variant="muted"
            isActive={items.some((item) => item.id === active)}
            tooltip={label}
            aria-label={label}
            data-testid="app-sidebar-more"
          >
            <MoreHorizontal />
            <span>{label}</span>
          </SidebarMenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="end" className="w-52">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <DropdownMenuItem
                key={item.id}
                aria-current={active === item.id ? 'page' : undefined}
                data-testid={`app-sidebar-view-${item.id}`}
                onClick={() => open(item.id)}
              >
                <Icon />
                {t(item.labelKey, item.labelFallback)}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

/** Below the primary views: the inbox while it needs the user, the activity panel and "More". */
function SecondaryViews() {
  const { active } = useViewSwitch();
  const { pendingCount } = useAutomationInbox();
  // The open view keeps its button, so clearing the inbox does not take it away.
  const inboxInBar = pendingCount > 0 || active === 'inbox';
  return (
    <SidebarMenu>
      {inboxInBar && <ViewButton item={INBOX_ITEM} pending={pendingCount} />}
      <ActivityPanelButton />
      <MoreViewsMenu items={inboxInBar ? MORE_VIEW_ITEMS : [INBOX_ITEM, ...MORE_VIEW_ITEMS]} />
    </SidebarMenu>
  );
}

/** The user's avatar and menu: preferences, a project's settings, keyboard shortcuts, logout. */
function UserMenu() {
  const { t } = useTranslation();
  const authUser = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const openShortcuts = useUIStore((s) => s.setKeyboardShortcutsOpen);
  const openPreferences = useUIStore((s) => s.openPreferences);
  const [pickingProject, setPickingProject] = useState(false);
  if (!authUser) return null;
  return (
    <>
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
            data-testid="app-sidebar-preferences"
            onClick={() => openPreferences('general')}
          >
            <Settings className="icon-sm" />
            {t('settings.title')}
          </DropdownMenuItem>
          <DropdownMenuItem
            data-testid="app-sidebar-project-settings"
            onClick={() => setPickingProject(true)}
          >
            <FolderCog className="icon-sm" />
            {t('sidebar.projectSettings', 'Project settings')}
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
      <ProjectSettingsDialog open={pickingProject} onOpenChange={setPickingProject} />
    </>
  );
}

/**
 * The global sidebar (openspec `composed-views`): at the window's left edge in
 * every view, it holds the organization, the views (the less used ones in a
 * "More" menu) and the user (whose menu opens the preferences and a project's
 * settings), and the buttons
 * that show or hide the left pane and the workbench (`PaneToggles`). It picks no
 * projects: the project filter is in each view's header (and Ctrl+K). It collapses to a column of icons (Ctrl+B / Cmd+B)
 * and never hides completely.
 */
export function AppSidebar() {
  return (
    // Above the views drawn beside it (single views `z-10`, boards `z-30` in
    // BoardOverlay) and below dialogs and popovers (`z-50`): its resize
    // separator overhangs their left edge and must stay reachable.
    <Sidebar collapsible="icon" data-testid="app-sidebar" className="z-40">
      <SidebarHeader>
        <div className="group-data-[collapsible=icon]:hidden">
          <OrgSwitcher />
        </div>
        <PaneToggles />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup data-testid="app-sidebar-primary-group">
          <SidebarGroupContent>
            <PrimaryViews />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto" data-testid="app-sidebar-secondary-group">
          <SidebarGroupContent>
            <SecondaryViews />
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
