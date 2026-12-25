import { automationCheck, type AutomationCheck } from '@funny/shared/contracts/automations';

/** The check's fields as they are typed. */
export interface CheckForm {
  command: string;
  /** Comma or space separated: "0, 1". */
  exitCodes: string;
  timeoutMinutes: string;
}

export const defaultCheckForm: CheckForm = { command: '', exitCodes: '0', timeoutMinutes: '10' };

export function checkFormOf(check: AutomationCheck): CheckForm {
  return {
    command: check.command,
    exitCodes: check.findings_exit_codes.join(', '),
    timeoutMinutes: String(check.timeout_minutes),
  };
}

/** The check the fields describe, or null while one of them is not valid. */
export function checkOf(form: CheckForm): AutomationCheck | null {
  const codes = form.exitCodes.split(/[\s,]+/).filter(Boolean);
  const parsed = automationCheck.safeParse({
    command: form.command,
    findings_exit_codes: codes.map(Number),
    timeout_minutes: Number(form.timeoutMinutes),
  });
  return parsed.success ? parsed.data : null;
}
