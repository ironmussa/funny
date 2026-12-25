import {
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

import { NewThreadButton } from '@/components/app-toolbar/NewThreadButton';
import { ProjectSettingsDialog } from '@/components/app-toolbar/ProjectSettingsDialog';
import { ToolbarTip } from '@/components/app-toolbar/ToolbarTip';
import { OrgSwitcher } from '@/components/OrgSwitcher';
import { NewProjectButton } from '@/components/project-scope/NewProjectButton';
import { ProjectScopeButton } from '@/components/project-scope/ProjectScopeButton';
import { ActivityPanelButton } from '@/components/sidebar/ActivityPanelButton';
import { KeyboardShortcutsDialog } from '@/components/sidebar/KeyboardShortcutsDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Separator } from '@/components/ui/separator';
import { ThreadSearchButton } from '@/components/view-header/ViewToolbars';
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
  const isActive = active === item.id;
  const Icon = item.icon;
  return (
    <ToolbarTip label={label}>
      <Button
        variant={isActive ? 'pressed' : 'muted'}
        size={pending > 0 ? 'sm' : 'icon-sm'}
        aria-label={label}
        aria-current={isActive ? 'page' : undefined}
        data-testid={`app-sidebar-view-${item.id}`}
        onClick={() => open(item.id)}
      >
        <Icon className="icon-base" />
        {pending > 0 && (
          <Badge variant="secondary" size="xs" data-testid={`app-sidebar-${item.id}-badge`}>
            {pending > 99 ? '99+' : pending}
          </Badge>
        )}
      </Button>
    </ToolbarTip>
  );
}

function PrimaryViews() {
  const { projectId } = useProjectScope();
  return PRIMARY_VIEW_ITEMS.map((item) =>
    item.needsProject && !projectId ? null : <ViewButton key={item.id} item={item} />,
  );
}

/** The menu of the views that have no button of their own. Marked while one of them is open. */
function MoreViewsMenu({ items }: { items: readonly ViewItem[] }) {
  const { t } = useTranslation();
  const { active, open } = useViewSwitch();
  const label = t('sidebar.more', 'More');
  const holdsActive = items.some((item) => item.id === active);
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
      <DropdownMenuContent align="end" className="w-52">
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
  );
}

/** At the right end: the inbox while it needs the user, the activity panel and "More". */
function SecondaryViews() {
  const { active } = useViewSwitch();
  const { pendingCount } = useAutomationInbox();
  // The open view keeps its button, so clearing the inbox does not take it away.
  const inboxInBar = pendingCount > 0 || active === 'inbox';
  return (
    <>
      {inboxInBar && <ViewButton item={INBOX_ITEM} pending={pendingCount} />}
      <ActivityPanelButton />
      <MoreViewsMenu items={inboxInBar ? MORE_VIEW_ITEMS : [INBOX_ITEM, ...MORE_VIEW_ITEMS]} />
    </>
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
              variant="ghost"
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
 * window in every view. On the left, the organization, the views, add
 * project and new thread; on the right, the project filter (also
 * Ctrl+K), the thread search, the inbox while it needs the user, the activity
 * panel, the less used views in a "More" menu and the user, whose menu opens
 * the preferences and a project's settings. It is the same in every view, and
 * nothing hides it. Its test ids keep the
 * `app-sidebar-` prefix of the column of icons it replaced.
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
      <nav
        aria-label={t('sidebar.views', 'Views')}
        className="flex items-center gap-0.5"
        data-testid="app-sidebar-primary-group"
      >
        <PrimaryViews />
      </nav>
      <Separator orientation="vertical" className="h-4" />
      <div className="flex items-center gap-0.5" data-testid="app-sidebar-create-group">
        <NewProjectButton testId="sidebar-new-project" />
        <NewThreadButton />
      </div>
      <div className="ml-auto flex items-center gap-0.5" data-testid="app-sidebar-secondary-group">
        <ProjectScopeButton testId="sidebar-project-filter" />
        <ThreadSearchButton testId="sidebar-search" />
        <SecondaryViews />
        <UserMenu />
      </div>
      <KeyboardShortcutsDialog />
    </header>
  );
}
