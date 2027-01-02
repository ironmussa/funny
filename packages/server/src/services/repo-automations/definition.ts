/**
 * An automation as a file of the repository defines it (openspec
 * repo-automations, D1 and D13): its text read into a definition, the version
 * of what it was read from, and the columns of the automation it becomes. Pure.
 *
 * @domain subdomain: Automation
 * @domain type: value-object
 * @domain layer: domain
 */

import { createHash } from 'node:crypto';

import {
  automationCheck,
  type AutomationCheck,
  automationPlace,
  type AutomationPlace,
  DEFAULT_AUTOMATION_PLACE,
  repoAutomationFile,
  type RepoAutomationFile,
  repoAutomationId,
} from '@funny/shared/contracts/automations';
import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '@funny/shared/models';
import { MAX_ROLE_INPUT_LENGTH, MAX_ROLE_INPUTS, ROLE_INPUT_NAME } from '@funny/shared/role-inputs';
import { err, ok, type Result } from 'neverthrow';
import { parse as parseYaml, stringify } from 'yaml';
import { z } from 'zod';

import type * as schema from '../../db/schema.js';
import { storedCheck } from '../automation-checks-stored.js';
import {
  modelRefusal,
  placeRefusal,
  providerRefusal,
  scheduleRefusal,
} from '../automation-rules.js';

/** The Markdown of a skill, by the name of the role input that carries it. */
const storedSkill = z.object({
  path: z.string(),
  files: z.record(z.string(), z.string()),
});
export type StoredSkill = z.output<typeof storedSkill>;

/** A definition with everything it names read: what is stored, and runs. */
const repoDefinition = z.object({
  id: z.string(),
  name: z.string(),
  schedule: z.string(),
  prompt: z.string(),
  skill: storedSkill.optional(),
  check: automationCheck.optional(),
  issues: repoAutomationFile.shape.issues,
  runs_in: repoAutomationFile.shape.runs_in,
  provider: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
});
export type RepoDefinition = z.output<typeof repoDefinition>;

/** What a definition was read from, each with git's id of its content (D13). */
const definitionSources = z.object({
  file: z.string(),
  prompt: z.object({ path: z.string(), oid: z.string() }).optional(),
  skill: z.object({ path: z.string(), oid: z.string() }).optional(),
});
export type DefinitionSources = z.output<typeof definitionSources>;

/** Which version of a definition it is: a hash of git's ids, not of the text. */
export const versionOf = ({ file, prompt, skill }: DefinitionSources): string =>
  hash([file, prompt?.oid ?? '', skill?.oid ?? ''].join('\n'));

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** A file that is not a definition, and whose it is when it says so. */
export interface InvalidFile {
  id?: string;
  message: string;
}

/** Read the text of a file. What it names (`prompt_file`, `skill`) is read by the caller. */
export function parseRepoFile(text: string): Result<RepoAutomationFile, InvalidFile> {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    // The first line says what and where; the rest draws the source.
    return err({ message: `not valid YAML: ${errorMessage(error).split('\n')[0]}` });
  }
  const named = z.object({ id: repoAutomationId }).safeParse(raw);
  const id = named.success ? named.data.id : undefined;
  const parsed = repoAutomationFile.safeParse(raw);
  if (!parsed.success) {
    const message = parsed.error.issues
      .map((issue) => [issue.path.join('.'), issue.message].filter(Boolean).join(': '))
      .join('; ');
    return err({ id, message });
  }
  const { schedule, provider = DEFAULT_PROVIDER, model, check, skill, runs_in } = parsed.data;
  const refusal =
    scheduleRefusal(schedule) ??
    providerRefusal(provider, !!check || !!skill) ??
    modelRefusal(model) ??
    placeRefusal(runs_in, provider);
  return refusal ? err({ id, message: refusal }) : ok(parsed.data);
}

/** One role input is kept for the findings of a check. */
export const MAX_SKILL_FILES = MAX_ROLE_INPUTS - 1;
export const SKILL_MAIN = 'SKILL.md';

/** The role input that carries a file of a skill: `SKILL.md` → `skill.md`. */
export const skillInputName = (file: string): string =>
  file === SKILL_MAIN ? 'skill.md' : `skill-${file.toLowerCase().replace(/[^a-z0-9.]+/g, '-')}`;

/** A skill as its run gets it, or why it cannot be given. */
export function skillOf(
  path: string,
  texts: ReadonlyMap<string, string>,
): Result<StoredSkill, string> {
  const files: Record<string, string> = {};
  for (const [file, text] of texts) {
    const name = skillInputName(file);
    if (!ROLE_INPUT_NAME.test(name)) return err(`the name of ${path}/${file} cannot be used`);
    if (name in files) return err(`${path} has two files named like ${file}`);
    if (text.length > MAX_ROLE_INPUT_LENGTH) return err(`${path}/${file} is too long`);
    files[name] = text;
  }
  return ok({ path, files });
}

/** Read the definition stored in `repo_automations.definition`. */
export function storedDefinition(raw: string | null): RepoDefinition | null {
  if (raw === null) return null;
  const parsed = parseStoredJson(repoDefinition, raw, 'definition');
  return parsed.ok ? parsed.value : null;
}

export function storedSources(raw: string | null): DefinitionSources | null {
  if (raw === null) return null;
  const parsed = parseStoredJson(definitionSources, raw, 'sources');
  return parsed.ok ? parsed.value : null;
}

/** The skill of an automation, or null: it has none, or one that cannot be read. */
export function skillConfig(raw: string | null): Result<StoredSkill | null, string> {
  if (raw === null) return ok(null);
  const parsed = parseStoredJson(storedSkill, raw, 'skill');
  return parsed.ok ? ok(parsed.value) : err(parsed.error);
}

/** The columns of an automation that its definition sets. */
export function columnsOf(definition: RepoDefinition) {
  const { name, prompt, schedule, check, issues, skill } = definition;
  return {
    name,
    prompt,
    schedule,
    provider: definition.provider ?? DEFAULT_PROVIDER,
    model: definition.model ?? DEFAULT_MODEL,
    effort: definition.effort ?? null,
    checkConfig: check ? JSON.stringify(check) : null,
    issuesConfig: issues ? JSON.stringify(issues) : null,
    runsIn: definition.runs_in ?? DEFAULT_AUTOMATION_PLACE,
    skillConfig: skill ? JSON.stringify(skill) : null,
  } satisfies Partial<typeof schema.automations.$inferInsert>;
}

type DefinedColumns = Omit<ReturnType<typeof columnsOf>, 'runsIn'> & { runsIn: string };

/** What its owner is told changed, by column: the names of the file's fields. */
const FIELD_NAMES: Record<keyof DefinedColumns, string> = {
  name: 'name',
  prompt: 'prompt',
  schedule: 'schedule',
  provider: 'provider',
  model: 'model',
  effort: 'effort',
  checkConfig: 'check',
  issuesConfig: 'issues',
  runsIn: 'runs_in',
  skillConfig: 'skill',
};

/** A column as compared: neither the spelling of a check nor outer spaces are a change. */
function comparable(columns: DefinedColumns, column: keyof DefinedColumns): string | null {
  const value = columns[column];
  if (column !== 'checkConfig') return value?.trim() ?? null;
  return storedCheck(value).match(
    (check) => approvalOf({ check }),
    () => value,
  );
}

/** The fields of the file in which `next` differs from what an automation has. */
export function changedFields(current: DefinedColumns, next: DefinedColumns): string[] {
  // SAFETY: FIELD_NAMES is a literal with exactly these keys.
  const columns = Object.keys(FIELD_NAMES) as Array<keyof DefinedColumns>;
  return columns
    .filter((column) => comparable(current, column) !== comparable(next, column))
    .map((column) => FIELD_NAMES[column]);
}

/** What its owner approves (D11; openspec automation-workspace, D7). */
export interface Approved {
  check?: AutomationCheck | null;
  /** Absent: a worktree. */
  runsIn?: string;
}

/**
 * A check and its place in one spelling: what its owner approves, stored whole
 * so that the old command can be shown beside a new one (D11). 'null' stands
 * for no check. The place is only written when it is not a worktree, so an
 * approval from before there was a choice stands for one.
 */
export function approvalOf({ check, runsIn = DEFAULT_AUTOMATION_PLACE }: Approved): string {
  const place = runsIn === DEFAULT_AUTOMATION_PLACE ? null : { runs_in: runsIn };
  if (!check) return JSON.stringify(place);
  const codes = [...new Set(check.findings_exit_codes)].sort((a, b) => a - b);
  return JSON.stringify({
    command: check.command,
    findings_exit_codes: codes,
    timeout_minutes: check.timeout_minutes,
    ...place,
  });
}

/**
 * Whether an automation of the repository has a check or a place its owner did
 * not approve (D11): no run starts then.
 */
export function awaitsApproval({
  source,
  checkConfig,
  runsIn,
  approvedCheck,
}: Pick<
  typeof schema.automations.$inferSelect,
  'source' | 'checkConfig' | 'runsIn' | 'approvedCheck'
>): boolean {
  if (source !== 'repo') return false;
  const check = storedCheck(checkConfig);
  return check.isErr() || approvalOf({ check: check.value, runsIn }) !== approvedCheck;
}

/** Names a check and its place on the way to the browser and back. */
export const checkVersionOf = (approved: Approved): string => hash(approvalOf(approved));

const storedPlace = z.object({ runs_in: automationPlace.default(DEFAULT_AUTOMATION_PLACE) });
const storedApproval = z.union([
  automationCheck.extend(storedPlace.shape),
  storedPlace.strict(),
  z.null(),
]);

/** What an approval stored (a null check: it had none); undefined when it was never given. */
export function approvedOf(
  approval: string | null,
): { check: AutomationCheck | null; place: AutomationPlace } | undefined {
  if (approval === null) return undefined;
  const parsed = parseStoredJson(storedApproval, approval, 'approval');
  if (!parsed.ok) return undefined;
  if (!parsed.value) return { check: null, place: DEFAULT_AUTOMATION_PLACE };
  const { runs_in: place, ...check } = parsed.value;
  return { check: 'command' in check ? check : null, place };
}

/** The text of the file that defines an automation, as a member saves one (D12). */
export function repoFileText(file: RepoAutomationFile): string {
  return stringify(file, { lineWidth: 0 });
}
