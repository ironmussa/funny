/**
 * The issue factory's merge and admission rows of the settings index
 * (`settings-index.ts`, openspec `settings-filter`): Project settings ›
 * Factory, from the merge policy to the paths that never make runs wait, in
 * their own file to keep the index readable. `scripts/fitness/check-settings-index.ts`
 * reads this file too.
 */
import type { SettingsIndexEntry } from './settings-index';

export const FACTORY_MERGE_ENTRIES = [
  {
    id: 'factory.usageHold',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryUsageHold',
    description: 'settings.projectFactoryUsageHoldDesc',
    keywords: ['usage', 'limit', 'quota', 'account', 'threshold', 'uso', 'cuota'],
  },
  {
    id: 'factory.autoMerge',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryAutoMerge',
    description: 'settings.projectFactoryAutoMergeLowDesc',
    keywords: ['merge', 'risk', 'high risk', 'review'],
  },
  {
    id: 'factory.sensitivePaths',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactorySensitivePaths',
    description: 'settings.projectFactorySensitivePathsDesc',
    keywords: ['risk', 'glob', 'paths'],
  },
  {
    id: 'factory.sizeGateEnabled',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactorySizeGate',
    description: 'settings.projectFactorySizeGateDesc',
    keywords: ['risk', 'size', 'lines', 'high risk', 'gate', 'limit'],
  },
  {
    id: 'factory.maxLowRiskLines',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryMaxLowRiskLines',
    description: 'settings.projectFactoryMaxLowRiskLinesDesc',
    keywords: ['risk', 'size', 'lines', 'high risk', 'limit'],
  },
  {
    id: 'factory.approvalAdjustMaxLines',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryApprovalAdjust',
    description: 'settings.projectFactoryApprovalAdjustDesc',
    keywords: ['approval', 'approve', 'high risk', 'merge', 'adjustment', 'carry'],
  },
  {
    id: 'factory.holdPathsAwaitingApproval',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryHoldPaths',
    description: 'settings.projectFactoryHoldPathsDesc',
    keywords: ['approval', 'approve', 'high risk', 'paths', 'files', 'conflict', 'wait'],
  },
  {
    id: 'factory.overlapIgnoredPaths',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryOverlapIgnoredPaths',
    description: 'settings.projectFactoryOverlapIgnoredPathsDesc',
    keywords: [
      'paths',
      'files',
      'overlap',
      'wait',
      'conflict',
      'translations',
      'locales',
      'ignore',
    ],
  },
  {
    id: 'factory.prComments',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryPrComments',
    description: 'settings.projectFactoryPrCommentsDesc',
    keywords: ['pull request', 'comments', 'review', 'reviewer', 'feedback', 'changes requested'],
  },
  {
    id: 'factory.prCommentBots',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactoryPrCommentBots',
    description: 'settings.projectFactoryPrCommentBotsDesc',
    keywords: ['bot', 'review bot', 'coderabbit', 'pull request', 'comments'],
  },
  {
    id: 'factory.sizeIgnoredPaths',
    scope: 'project',
    page: 'factory',
    kind: 'row',
    title: 'settings.projectFactorySizeIgnoredPaths',
    description: 'settings.projectFactorySizeIgnoredPathsDesc',
    keywords: ['risk', 'size', 'glob', 'paths', 'exclude', 'ignore'],
  },
] as const satisfies readonly SettingsIndexEntry[];
