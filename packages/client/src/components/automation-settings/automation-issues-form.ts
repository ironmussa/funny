import { automationIssues, type AutomationIssues } from '@funny/shared/contracts/automations';

/** The issues' fields as they are typed. */
export interface IssuesForm {
  mode: AutomationIssues['mode'];
  label: string;
  /** Empty: the mode's own limit. */
  maxOpen: string;
}

export const defaultIssuesForm: IssuesForm = { mode: 'grouped', label: '', maxOpen: '' };

export function issuesFormOf(issues: AutomationIssues): IssuesForm {
  return {
    mode: issues.mode,
    label: issues.label ?? '',
    maxOpen: issues.max_open === undefined ? '' : String(issues.max_open),
  };
}

/** The issue settings the fields describe, or null while one of them is not valid. */
export function issuesOf(form: IssuesForm): AutomationIssues | null {
  const parsed = automationIssues.safeParse({
    mode: form.mode,
    label: form.label.trim() || undefined,
    max_open: form.maxOpen.trim() ? Number(form.maxOpen) : undefined,
  });
  return parsed.success ? parsed.data : null;
}
