import {
  BarChart3,
  BookOpenCheck,
  ClipboardList,
  ChevronsUpDown,
  Columns3,
  Factory,
  Inbox,
  Keyboard,
  LogOut,
  MessagesSquare,
  Settings,
  User,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { PaneToggles } from '@/components/app-sidebar/PaneToggles';
import { ProjectSettingsLauncher } from '@/components/app-sidebar/ProjectSettingsLauncher';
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
import { buildPath } from '@/lib/url';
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

/** Utility views anchored to the bottom of the sidebar content above the footer. */
const SECONDARY_VIEW_ITEMS: readonly ViewItem[] = [
  {
    id: 'inbox',
    icon: Inbox,
    labelKey: 'automationInbox.title',
    labelFallback: 'Automation Inbox',
  },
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

/** A group of view entries, optionally followed by the activity panel's button. */
function ViewMenu({
  items,
  includeActivity = false,
}: {
  items: readonly ViewItem[];
  includeActivity?: boolean;
}) {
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
      {includeActivity && <ActivityPanelButton />}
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
 * every view, it holds the organization, the views, the way to a project's
 * settings and the user (whose menu opens the preferences), and the buttons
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
            <ViewMenu items={PRIMARY_VIEW_ITEMS} />
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup className="mt-auto" data-testid="app-sidebar-secondary-group">
          <SidebarGroupContent>
            <ViewMenu items={SECONDARY_VIEW_ITEMS} includeActivity />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <ProjectSettingsLauncher />
          </SidebarMenuItem>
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
