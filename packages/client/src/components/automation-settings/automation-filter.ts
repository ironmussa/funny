import type { Automation } from '@funny/shared';
import type { RepoAutomation } from '@funny/shared/contracts/automations';
import { includesSearchText } from '@funny/shared/lib/text-search';

/** Which automations a list shows, by whether they are on. */
export const AUTOMATION_STATUSES = ['all', 'on', 'off'] as const;
export type AutomationStatus = (typeof AUTOMATION_STATUSES)[number];

export interface AutomationFilter {
  /** Only the ones with this text in their name, prompt or file. */
  search: string;
  status: AutomationStatus;
}

/** Its name, or its file's while the file was never valid. */
export const repoAutomationName = ({ definition, path }: RepoAutomation) =>
  definition?.name ?? path.split('/').at(-1) ?? path;

/** Whether some member has it on; one whose file is gone runs no more. */
export const isRepoAutomationOn = ({ enabled, removed }: RepoAutomation) => enabled && !removed;

function matches({ search, status }: AutomationFilter, on: boolean, texts: string[]) {
  if (status !== 'all' && on !== (status === 'on')) return false;
  const needle = search.trim();
  return !needle || texts.some((text) => includesSearchText(text, needle));
}

export const matchesAutomation = (a: Automation, filter: AutomationFilter) =>
  matches(filter, a.enabled, [a.name, a.prompt]);

export const matchesRepoAutomation = (automation: RepoAutomation, filter: AutomationFilter) =>
  matches(filter, isRepoAutomationOn(automation), [
    repoAutomationName(automation),
    automation.path,
    automation.definition?.prompt ?? '',
  ]);
