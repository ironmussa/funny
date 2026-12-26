import type { AgentProvider, Automation } from '@funny/shared';
import type { RepoAutomation } from '@funny/shared/contracts/automations';
import { getDefaultModel } from '@funny/shared/models';

import { createAutomation, updateAutomation } from '@/data/automations/actions';
import { normalizeEffort } from '@/lib/providers';

import { checkFormOf, checkOf } from './automation-check-form';
import { canRunIn, defaultForm, type FormState } from './automation-form';
import { issuesFormOf, issuesOf } from './automation-issues-form';

/** The dialog's form for an automation being edited. */
export function formFromAutomation(a: Automation): FormState {
  return {
    name: a.name,
    prompt: a.prompt,
    schedule: a.schedule,
    provider: a.provider,
    model: a.model,
    effort: normalizeEffort(a.model, a.provider, a.effort),
    permissionMode: a.permissionMode,
    check: a.check ? checkFormOf(a.check) : null,
    issues: a.issues ? issuesFormOf(a.issues) : null,
    runsIn: a.runsIn,
  };
}

/** The dialog's form for a copy, made in funny, of an automation of the repository. */
export function formFromRepoAutomation(
  definition: NonNullable<RepoAutomation['definition']>,
): FormState {
  const { name, prompt, schedule, check, issues } = definition;
  // SAFETY: the server refuses a file whose provider is not one of funny's.
  const provider = (definition.provider ?? defaultForm.provider) as AgentProvider;
  const model = definition.model ?? getDefaultModel(provider);
  return {
    ...defaultForm,
    name,
    prompt,
    schedule,
    provider,
    model,
    effort: normalizeEffort(model, provider, definition.effort),
    check: check ? checkFormOf(check) : null,
    issues: issues ? issuesFormOf(issues) : null,
    runsIn: definition.runs_in ?? defaultForm.runsIn,
  };
}

/** The issue settings to save: none without a check. */
const savedIssues = ({ check, issues }: FormState) => (check && issues ? issuesOf(issues) : null);

/** A form can be saved once it has a name, a prompt and, with a check, a valid one. */
export function isFormComplete(form: FormState): boolean {
  if (!form.name.trim() || !form.prompt.trim()) return false;
  if (!canRunIn(form.runsIn, form.provider)) return false;
  if (!form.check) return true;
  return checkOf(form.check) !== null && (!form.issues || issuesOf(form.issues) !== null);
}

function fieldsOf(form: FormState) {
  return {
    name: form.name.trim(),
    prompt: form.prompt.trim(),
    schedule: form.schedule,
    provider: form.provider,
    model: form.model,
    effort: form.effort || null,
    permissionMode: form.permissionMode,
    runsIn: form.runsIn,
  };
}

interface SaveAutomationInput {
  form: FormState;
  /** The project the automation is created in, or moves to. */
  targetProjectId: string;
  /** The automation being edited; null creates one. */
  editingId: string | null;
  /** The project the edited automation is in now. */
  editingProjectId: string | null;
}

async function saveEdited(input: SaveAutomationInput, editingId: string) {
  const updated = await updateAutomation(editingId, {
    // Sent only when changed: the server re-checks access to the new project.
    projectId: input.targetProjectId !== input.editingProjectId ? input.targetProjectId : undefined,
    ...fieldsOf(input.form),
    check: input.form.check && checkOf(input.form.check),
    issues: savedIssues(input.form),
  });
  return updated.isErr() ? null : editingId;
}

async function saveCreated(input: SaveAutomationInput) {
  const created = await createAutomation({
    projectId: input.targetProjectId,
    ...fieldsOf(input.form),
    check: (input.form.check && checkOf(input.form.check)) ?? undefined,
    issues: savedIssues(input.form) ?? undefined,
  });
  return created.isErr() ? null : created.value.id;
}

/**
 * Updates the edited automation or creates a new one. Answers its id, or null
 * for a refused save (an invalid schedule): the action's toast says why.
 */
export function saveAutomation(input: SaveAutomationInput): Promise<string | null> {
  return input.editingId ? saveEdited(input, input.editingId) : saveCreated(input);
}
