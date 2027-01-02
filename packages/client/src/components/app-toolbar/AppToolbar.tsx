import {
  Activity,
  BarChart3,
  BookOpenCheck,
  ClipboardList,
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

import { LiveStats } from '@/components/app-toolbar/LiveStats';
import { NewThreadButton } from '@/components/app-toolbar/NewThreadButton';
import { ProjectSettingsDialog } from '@/components/app-toolbar/ProjectSettingsDialog';
import { ToolbarTip } from '@/components/app-toolbar/ToolbarTip';
import { OrgSwitcher } from '@/components/OrgSwitcher';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { KeyboardShortcutsDialog } from '@/components/sidebar/KeyboardShortcutsDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { ButtonIndicator } from '@/components/ui/button-indicator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import { useAutomationInbox } from '@/data/automations/hooks';
import { useWorkflowApprovals } from '@/data/workflow-runs/hooks';
import { type SwitchableView, useViewSwitch } from '@/hooks/use-view-switch';
import { useAuthStore } from '@/stores/auth-store';
import { usePulseStore } from '@/stores/pulse-store';
import { useUIStore } from '@/stores/ui-store';

interface ViewItem {
  id: SwitchableView;
  icon: LucideIcon;
  labelKey: string;
  labelFallback: string;
}

/**
 * The primary views, in switcher order: the composed ones and the workflows,
 * which ask for a project unless one is picked. The test runner opens from the
 * workbench's launcher (`ToolLauncher`).
 */
const PRIMARY_VIEW_ITEMS: readonly ViewItem[] = [
  {
    id: 'pulse',
    icon: Activity,
    labelKey: 'sidebar.pulse',
    labelFallback: 'Pulse',
  },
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
  {
    id: 'workflows',
    icon: Workflow,
    labelKey: 'sidebar.workflows',
    labelFallback: 'Workflows',
  },
];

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

/** A view's button in the bar, with a dot while something waits in it; its name says how many. */
function ViewButton({ item, pending = 0 }: { item: ViewItem; pending?: number }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const name = t(item.labelKey, item.labelFallback);
  const label =
    pending > 0 ? `${name} · ${t('automationInbox.pendingCount', { count: pending })}` : name;
  const isActive = active === item.id;
  const Icon = item.icon;
  return (
    <ToolbarTip label={label}>
      <Button
        variant={isActive ? 'pressed' : 'muted'}
        size="icon-sm"
        className="relative"
        aria-label={label}
        aria-current={isActive ? 'page' : undefined}
        data-testid={`app-sidebar-view-${item.id}`}
        onClick={() => open(item.id)}
      >
        <Icon className="icon-base" />
        {pending > 0 && <ButtonIndicator testId={`app-sidebar-${item.id}-dot`} />}
      </Button>
    </ToolbarTip>
  );
}

function PrimaryViews() {
  const { pendingCount } = useAutomationInbox();
  const pulseUnread = usePulseStore((s) => s.counts.unread);
  const waiting: Partial<Record<ViewItem['id'], number>> = {
    pulse: pulseUnread,
    inbox: pendingCount,
    workflows: useWorkflowApprovals().length,
  };
  return PRIMARY_VIEW_ITEMS.map((item) => (
    <ViewButton key={item.id} item={item} pending={waiting[item.id]} />
  ));
}

/** The menu of the views that have no button of their own. Marked while one of them is open. */
function MoreViewsMenu() {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const label = t('sidebar.more', 'More');
  const holdsActive = MORE_VIEW_ITEMS.some((item) => item.id === active);
  return (
    <DropdownMenu>
      <ToolbarTip label={label}>
        <DropdownMenuTrigger asChild>
          <Button
            variant={holdsActive ? 'pressed' : 'muted-menu'}
            size="icon-sm"
            aria-label={label}
            data-active={holdsActive}
            data-testid="app-sidebar-more"
          >
            <MoreHorizontal className="icon-base" />
          </Button>
        </DropdownMenuTrigger>
      </ToolbarTip>
      <DropdownMenuContent align="start" className="w-52">
        {MORE_VIEW_ITEMS.map((item) => {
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
  const name = authUser.displayName || authUser.username;
  return (
    <>
      <DropdownMenu>
        <ToolbarTip label={name}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="avatar"
              size="icon-sm"
              data-testid="app-sidebar-user-menu"
              aria-label={name}
            >
              <Avatar size="sm">
                <AvatarFallback textSize="xs" name={authUser.displayName || undefined}>
                  {initials(authUser.displayName) || <User className="icon-sm" />}
                </AvatarFallback>
              </Avatar>
            </Button>
          </DropdownMenuTrigger>
        </ToolbarTip>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuLabel data-testid="app-sidebar-user-name">
            <span className="block truncate">{authUser.displayName}</span>
            <span className="text-muted-foreground block truncate text-xs font-normal">
              @{authUser.username}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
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
 * The app toolbar (openspec `composed-views`): one row across the top of the
 * window in every view. Every tool is on the left: the organization, new thread
 * and add project, the views, then the project filter (also Ctrl+K), the
 * activity panel and the less used views in a "More" menu. At the right end are what is
 * going on now (`LiveStats`) and the user, whose menu opens the preferences and a
 * project's settings. It is the same in every view,
 * and nothing hides it. Its test ids keep the `app-sidebar-` prefix of the
 * column of icons it replaced.
 */
export function AppToolbar() {
  const { t } = useTranslation();
  return (
    <header
      data-testid="app-sidebar"
      className="bg-sidebar text-sidebar-foreground border-border flex h-10 shrink-0 items-center gap-2 border-b px-1"
    >
      {/* Empty without organizations: the switcher renders nothing. */}
      <div className="w-44 shrink-0 empty:hidden">
        <OrgSwitcher />
      </div>
      <div className="flex items-center gap-0.5" data-testid="app-sidebar-create-group">
        <NewThreadButton />
        <NewProjectButton testId="sidebar-new-project" />
      </div>
      <Separator orientation="vertical" className="h-4" />
      <nav
        aria-label={t('sidebar.views', 'Views')}
        className="flex items-center gap-0.5"
        data-testid="app-sidebar-primary-group"
      >
        <PrimaryViews />
      </nav>
      <Separator orientation="vertical" className="h-4" />
      <div className="flex items-center gap-0.5" data-testid="app-sidebar-secondary-group">
        <ProjectScopeButton testId="sidebar-project-filter" />
        <ActivityPanelButton />
        <MoreViewsMenu />
      </div>
      <div className="ml-auto flex items-center gap-1">
        <LiveStats />
        <UserMenu />
      </div>
      <KeyboardShortcutsDialog />
    </header>
  );
}
