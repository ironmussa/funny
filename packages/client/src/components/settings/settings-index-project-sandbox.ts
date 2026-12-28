/**
 * The sandbox rows of Project settings › General in the settings index
 * (`settings-index.ts`, openspec `settings-filter`), rendered by
 * `ProjectSandboxSetting`. `scripts/fitness/check-settings-index.ts` reads
 * this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

export const PROJECT_SANDBOX_ENTRIES = [
  {
    id: 'project-general.sandbox',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'settings.projectSandbox',
    titleDefault: 'Sandbox',
  },
  {
    id: 'project-general.sandbox-variant',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'settings.projectSandboxVariant',
    titleDefault: 'Sandbox type',
    description: 'settings.projectSandboxVariantDesc',
    descriptionDefault:
      'Desktop adds a virtual screen where the agent can open programs and use them. Android adds an Android device the agent can install apps on and take screenshots of (x86_64 apps, no Google Play)',
    keywords: [
      'desktop',
      'electron',
      'screen',
      'gui',
      'escritorio',
      'android',
      'apk',
      'adb',
      'emulator',
      'emulador',
    ],
  },
  {
    id: 'project-general.sandbox-size',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'settings.projectSandboxSize',
    titleDefault: 'Sandbox size',
    description: 'settings.projectSandboxSizeDesc',
    descriptionDefault: 'Machine size for new sandboxes',
  },
  {
    id: 'project-general.factory-sandbox',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'settings.projectFactorySandbox',
    titleDefault: 'Factory in sandbox',
    description: 'settings.projectFactorySandboxDesc',
    descriptionDefault:
      'Your issue factory runs its threads in this sandbox. Off, it runs them in worktrees. Your own new threads follow the default thread mode.',
    keywords: ['issue factory', 'instabox', 'railway', 'isolation', 'fábrica'],
  },
  {
    id: 'project-general.sandbox-public-backup',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'settings.projectSandboxPublicBackup',
    titleDefault: 'Copy work to a public repository',
    description: 'settings.projectSandboxPublicBackupDesc',
    descriptionDefault:
      'A sandbox keeps a copy of its work in the project’s repository, so losing the machine does not lose it. On a public repository anyone can read that copy, uncommitted files included, so it is off unless you turn it on. Applies to new sandboxes.',
    keywords: ['backup', 'copia', 'refs/funny/backup', 'público'],
  },
] as const satisfies readonly SettingsIndexEntry[];
