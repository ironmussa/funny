import type { AgentProvider, AutomationSchedule, PermissionMode } from '@funny/shared';
import {
  type AutomationPlace,
  DEFAULT_AUTOMATION_PLACE,
} from '@funny/shared/contracts/automations';
import {
  AUTOMATION_PROVIDERS,
  DEFAULT_PROVIDER,
  getDefaultModel,
  SANDBOX_AGENT_PROVIDERS,
} from '@funny/shared/models';

import { PROVIDERS } from '@/lib/providers';

import type { CheckForm } from './automation-check-form';
import type { IssuesForm } from './automation-issues-form';

export const SCHEDULE_PRESETS: { value: string; label: string }[] = [
  { value: '*/15 * * * *', label: 'Every 15 min' },
  { value: '*/30 * * * *', label: 'Every 30 min' },
  { value: '0 * * * *', label: 'Every hour' },
  { value: '0 */2 * * *', label: 'Every 2 hours' },
  { value: '0 */6 * * *', label: 'Every 6 hours' },
  { value: '0 */12 * * *', label: 'Every 12 hours' },
  { value: '0 9 * * *', label: 'Daily at 9am' },
  { value: '0 9 * * 1', label: 'Weekly (Mon 9am)' },
];

/** Find a friendly label for a cron expression, or show the raw expression */
export function getScheduleLabel(cron: string): string {
  const preset = SCHEDULE_PRESETS.find((p) => p.value === cron);
  return preset?.label ?? cron;
}

/**
 * The providers the form offers: the ones funny can hold to read-only. An
 * automation saved earlier on another one still shows it, so it can be changed.
 */
export function automationProviderOptions(
  current: AgentProvider,
): { value: AgentProvider; label: string }[] {
  return PROVIDERS.filter(
    ({ value }) => AUTOMATION_PROVIDERS.includes(value) || value === current,
  ).map(({ value, label }) => ({ value, label }));
}

/** A sandbox runs only some providers; the server refuses the rest. */
export const canRunIn = (place: AutomationPlace, provider: string): boolean =>
  place !== 'sandbox' || SANDBOX_AGENT_PROVIDERS.includes(provider);

export interface FormState {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  provider: AgentProvider;
  model: string;
  /** '' when the model has no effort levels (the field is then not sent). */
  effort: string;
  permissionMode: PermissionMode;
  /** null: runs start their agent directly. */
  check: CheckForm | null;
  /** null: the findings open no issue. Only sent with a check. */
  issues: IssuesForm | null;
  /** Where its runs work. */
  runsIn: AutomationPlace;
}

export const defaultForm: FormState = {
  name: '',
  prompt: '',
  schedule: '0 * * * *',
  provider: DEFAULT_PROVIDER,
  model: getDefaultModel(DEFAULT_PROVIDER),
  effort: 'high',
  permissionMode: 'autoEdit',
  check: null,
  issues: null,
  runsIn: DEFAULT_AUTOMATION_PLACE,
};
