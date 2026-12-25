/**
 * The check an automation has, as its row stores it.
 *
 * @domain subdomain: Automation
 * @domain type: value-object
 * @domain layer: domain
 */

import { automationCheck, type AutomationCheck } from '@funny/shared/contracts/automations';
import { parseStoredJson } from '@funny/shared/json-validation';
import { err, ok, type Result } from 'neverthrow';

/** The check stored on an automation: none, one, or a text that is not one. */
export function storedCheck(raw: string | null): Result<AutomationCheck | null, string> {
  if (raw === null) return ok(null);
  const parsed = parseStoredJson(automationCheck, raw, 'check');
  return parsed.ok ? ok(parsed.value) : err(parsed.error);
}
