import {
  Settings,
  Server,
  Sparkles,
  Boxes,
  Container,
  Bot,
  Terminal,
  FileJson2,
  Webhook,
  Timer,
  Workflow,
  UserPlus,
  Cpu,
  Factory,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';

const baseSettingsItems = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'agent-resources', label: 'Agent Resources', icon: Boxes },
  { id: 'agent-profiles', label: 'Agent Profiles', icon: Bot },
  { id: 'mcp-server', label: 'MCP Server', icon: Server },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'startup-commands', label: 'Startup Commands', icon: Terminal },
  { id: 'project-config', label: 'Project Config', icon: FileJson2 },
  { id: 'hooks', label: 'Hooks', icon: Webhook },
  { id: 'automations', label: 'Automations', icon: Timer },
  { id: 'pipelines', label: 'Pipelines', icon: Workflow },
] as const;

/**
 * Every routable project-settings page id — the base items plus the ones
 * `buildSettingsItems` adds conditionally. Route sync uses this to decide
 * whether `/settings/:page` is valid; a missing id silently bounces the user
 * back to the thread view, so keep it in sync with `buildSettingsItems`.
 */
export const routableSettingsIds: ReadonlySet<string> = new Set<string>([
  ...baseSettingsItems.map((i) => i.id),
  'factory',
  'security',
  'collaborators',
  'runner',
  'sandbox',
]);
export type SettingsItemId =
  | (typeof baseSettingsItems)[number]['id']
  | 'factory'
  | 'security'
  | 'collaborators'
  | 'runner'
  | 'sandbox';

export interface SettingsNavItem {
  id: SettingsItemId;
  label: string;
  icon: LucideIcon;
}

/**
 * Project-config tabs mutate shared, server-owned project state, so they're
 * limited to the project's admins. Plain collaborators get a read-only
 * experience (the tabs are hidden; the server also rejects their writes).
 */
const PROJECT_ADMIN_ONLY_TABS: ReadonlySet<string> = new Set(['general', 'startup-commands']);

/**
 * The project's sandbox as a page of its own (`ProjectSandboxPage`). Only the
 * mobile list offers it: desktop has the same rows in General.
 */
export const sandboxSettingsItem: SettingsNavItem = {
  id: 'sandbox',
  label: 'Sandbox',
  icon: Container,
};

/**
 * Builds the per-project settings menu, applying project-admin gating in one
 * place so the desktop sidebar and the mobile settings list never drift apart.
 *
 * Instance-wide / server-admin pages (Users, Team Members, Organizations, …)
 * deliberately do NOT live here — they belong to the global "Preferences"
 * surface (see PreferencesPanel). funny has exactly two settings surfaces:
 * General (instance-wide, in Preferences) and per-project (here).
 */
export function buildSettingsItems(opts: {
  selectedProjectId: string | null;
  isProjectAdmin: boolean;
  /** Which runner serves the project is an OWNER decision (project-runner-binding). */
  isProjectOwner?: boolean;
}): SettingsNavItem[] {
  const { selectedProjectId, isProjectAdmin, isProjectOwner } = opts;

  let items: SettingsNavItem[] = [...baseSettingsItems];

  if (selectedProjectId) {
    // The issue factory and the project's secrets are per-member (each one has
    // their own factory and personal secrets), so every member gets the pages;
    // the pages themselves gate what a viewer may change.
    const afterPipelines = items.findIndex((item) => item.id === 'pipelines') + 1;
    items.splice(
      afterPipelines,
      0,
      { id: 'factory', label: 'Factory', icon: Factory },
      { id: 'security', label: 'Security', icon: ShieldCheck },
    );
    if (!isProjectAdmin) {
      // Collaborators may freely configure their OWN runner/checkout (worktrees,
      // hooks, MCP, skills, .funny.json all proxy to their personal runner).
      // Only the shared, server-owned config is gated to project admins.
      items = items.filter((item) => !PROJECT_ADMIN_ONLY_TABS.has(item.id));
    } else {
      // Managing who can access THIS project is a project-admin action.
      items.push({ id: 'collaborators', label: 'Collaborators', icon: UserPlus });
    }
    if (isProjectOwner) items.push({ id: 'runner', label: 'Runner', icon: Cpu });
  }

  return items;
}

export const settingsLabelKeys: Record<SettingsItemId, string> = {
  general: 'settings.general',
  'agent-resources': 'settings.agentResources',
  'agent-profiles': 'settings.agentProfiles',
  'mcp-server': 'settings.mcpServer',
  skills: 'settings.skills',
  'startup-commands': 'startup.title',
  'project-config': 'projectConfig.title',
  hooks: 'hooks.title',
  automations: 'settings.automations',
  pipelines: 'settings.pipelines',
  factory: 'settings.factory',
  security: 'settings.security',
  collaborators: 'Collaborators',
  runner: 'projectRunner.title',
  sandbox: 'settings.projectSandbox',
};
