/**
 * The storage cleanup part of the settings index (`settings-index.ts`, openspec
 * `settings-filter`): Preferences › Worktrees › Cleanup and the project's
 * "Automatic worktree cleanup" row, in its own file to keep the index readable.
 * `scripts/fitness/check-settings-index.ts` reads this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

export const WORKTREE_ENTRIES = [
  {
    id: 'worktrees.cleanup',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'section',
    title: 'cleanup.title',
    keywords: ['storage', 'disk', 'limpieza', 'limpeza'],
  },
  {
    id: 'worktrees.cleanup-enabled',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.enabled',
    description: 'cleanup.enabledDesc',
    keywords: ['automatic', 'hourly'],
  },
  {
    id: 'worktrees.cleanup-inactive',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.inactive',
    description: 'cleanup.inactiveDesc',
    keywords: ['days', 'stale'],
  },
  {
    id: 'worktrees.cleanup-settled',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.settled',
    description: 'cleanup.settledDesc',
    keywords: ['archived', 'completed'],
  },
  {
    id: 'worktrees.cleanup-merged',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.merged',
    description: 'cleanup.mergedDesc',
    keywords: ['pull request', 'squash', 'rebase'],
  },
  {
    id: 'worktrees.cleanup-no-commits',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.noCommits',
    description: 'cleanup.noCommitsDesc',
    keywords: ['default branch'],
  },
  {
    id: 'worktrees.cleanup-keep-changes',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.keepChanges',
    description: 'cleanup.keepChangesDesc',
    keywords: ['uncommitted', 'ignored', 'untracked'],
  },
  {
    id: 'worktrees.cleanup-delete-with-threads',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.deleteWithThreads',
    description: 'cleanup.deleteWithThreadsDesc',
    keywords: ['delete thread'],
  },
  {
    id: 'worktrees.cleanup-scratch',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.scratch',
    description: 'cleanup.scratchDesc',
    keywords: ['scratch folders'],
  },
  {
    id: 'worktrees.cleanup-run-now',
    scope: 'preferences',
    page: 'worktrees',
    kind: 'row',
    title: 'cleanup.runNow',
    description: 'cleanup.runNowDesc',
    keywords: ['delete now', 'orphaned'],
  },
  {
    id: 'project-general.worktree-cleanup',
    scope: 'project',
    page: 'general',
    kind: 'row',
    title: 'cleanup.project',
    description: 'cleanup.projectDesc',
    keywords: ['inherit', 'custom', 'storage'],
  },
] as const satisfies readonly SettingsIndexEntry[];
