/** An automation's file read into a definition, and what the files change (D1, D8, D13). */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

import {
  approvalOf,
  approvedOf,
  awaitsApproval,
  changedFields,
  checkVersionOf,
  columnsOf,
  parseRepoFile,
  type RepoDefinition,
  repoFileText,
  skillInputName,
  skillOf,
  versionOf,
} from '../../services/repo-automations/definition.js';
import {
  type DefinitionsPlan,
  type KnownDefinition,
  planDefinitions,
  type ReadFile,
} from '../../services/repo-automations/plan.js';

const full = `
id: dead-code
name: Dead code
schedule: '0 3 * * 1'
prompt_file: .funny/prompts/dead-code.md
skill: skills/fallow
check:
  command: bunx fallow dead-code
  findings_exit_codes: [0, 1]
  timeout_minutes: 20
issues: { mode: grouped, label: maintenance, max_open: 3 }
provider: claude
model: opus
effort: high
`;
const small = "id: a\nname: A\nschedule: '0 3 * * *'\nprompt: look\n";

describe("an automation's file", () => {
  const ours = new URL('../../../../../.funny/automations/', import.meta.url);
  test.each(readdirSync(ours))("this repository's %s is valid", (file) => {
    const read = parseRepoFile(readFileSync(new URL(file, ours), 'utf8'));
    expect(read._unsafeUnwrap().id).toBe(file.replace(/\.ya?ml$/, ''));
  });

  test('the example of the guide is valid', () => {
    const guide = readFileSync(
      new URL('../../../../../docs/guides/repo-automations.md', import.meta.url),
      'utf8',
    );
    const example = /```yaml\n([\s\S]*?)```/.exec(guide)?.[1] ?? '';
    expect(parseRepoFile(example)._unsafeUnwrap()).toMatchObject({
      id: 'dead-code',
      issues: { mode: 'grouped' },
    });
  });

  test('every field is read', () => {
    expect(parseRepoFile(full)._unsafeUnwrap()).toEqual({
      id: 'dead-code',
      name: 'Dead code',
      schedule: '0 3 * * 1',
      prompt_file: '.funny/prompts/dead-code.md',
      skill: 'skills/fallow',
      check: {
        command: 'bunx fallow dead-code',
        findings_exit_codes: [0, 1],
        timeout_minutes: 20,
      },
      issues: { mode: 'grouped', label: 'maintenance', max_open: 3 },
      provider: 'claude',
      model: 'opus',
      effort: 'high',
    });
  });

  test('a small one takes the defaults', () => {
    const file = parseRepoFile(`${small}check: { command: look }\n`)._unsafeUnwrap();
    expect(file.check).toEqual({ command: 'look', findings_exit_codes: [0], timeout_minutes: 10 });
    expect(columnsOf({ ...file, prompt: 'look', skill: undefined })).toMatchObject({
      provider: 'claude',
      effort: null,
      issuesConfig: null,
      skillConfig: null,
    });
  });

  test.each([
    ['not YAML', 'id: [', 'not valid YAML', undefined],
    ['an unknown field', `${small}permissionMode: bypassPermissions\n`, 'permissionMode', 'a'],
    ['no id', small.replace('id: a\n', ''), 'id', undefined],
    ['an id that is not one', small.replace('id: a', 'id: A b'), 'id', undefined],
    ['a schedule that does not parse', small.replace('0 3 * * *', 'daily'), 'cron schedule', 'a'],
    ['two prompts', `${small}prompt_file: .funny/a.md\n`, 'not both', 'a'],
    ['no prompt', small.replace('prompt: look\n', ''), 'prompt_file', 'a'],
    ['a prompt outside .funny', small.replace('prompt: look', 'prompt_file: a.md'), '.funny/', 'a'],
    [
      'a path that leaves',
      small.replace('prompt: look', 'prompt_file: .funny/../a.md'),
      'leave',
      'a',
    ],
    ['an absolute skill', `${small}skill: /etc\n`, 'skill', 'a'],
    ['issues without a check', `${small}issues: { mode: grouped }\n`, 'need a check', 'a'],
    ['the automatic model', `${small}model: funny-auto\n`, 'Auto', 'a'],
    ['a provider funny cannot hold', `${small}provider: antigravity\n`, 'read-only', 'a'],
    [
      'a sandbox its provider cannot use',
      `${small}runs_in: sandbox\nprovider: codex\n`,
      'codex',
      'a',
    ],
    ['the main checkout', `${small}runs_in: local\n`, 'runs_in', 'a'],
    ['a skill where no thread is read-only', `${small}skill: s\nprovider: pi\n`, 'pi', 'a'],
  ])('%s is refused, and says whose file it is', (_name, text, reason, id) => {
    const refused = parseRepoFile(text)._unsafeUnwrapErr();
    expect(refused.message).toContain(reason);
    expect(refused.id).toBe(id);
  });

  test('a saved automation reads back the same', () => {
    const file = parseRepoFile(
      `${small.replace('look', '"two\\nlines: with # signs"')}check: { command: "a | b" }\n`,
    )._unsafeUnwrap();
    expect(parseRepoFile(repoFileText(file))._unsafeUnwrap()).toEqual(file);
  });
});

describe('a skill', () => {
  test('its files become role inputs', () => {
    expect(['SKILL.md', 'Deep_Modules.md'].map(skillInputName)).toEqual([
      'skill.md',
      'skill-deep-modules.md',
    ]);
  });

  test('one whose files cannot be told apart, or named, is refused', () => {
    const two = new Map([
      ['SKILL.md', 'a'],
      ['a_b.md', 'b'],
      ['a-b.md', 'c'],
    ]);
    expect(skillOf('s', two)._unsafeUnwrapErr()).toContain('two files named like');
    const long = new Map([[`${'x'.repeat(60)}.md`, 'a']]);
    expect(skillOf('s', long)._unsafeUnwrapErr()).toContain('cannot be used');
  });
});

describe('versions', () => {
  const definition: RepoDefinition = { id: 'a', name: 'A', schedule: '0 3 * * *', prompt: 'look' };
  const check = { command: 'c', findings_exit_codes: [1, 0], timeout_minutes: 10 };

  test('it covers everything the definition was read from', () => {
    const base = { file: 'f' };
    const versions = [
      base,
      { file: 'g' },
      { ...base, prompt: { path: 'p', oid: '1' } },
      { ...base, skill: { path: 'p', oid: '1' } },
      { ...base, skill: { path: 'p', oid: '2' } },
    ].map(versionOf);
    expect(new Set(versions).size).toBe(5);
  });

  test('the fields that changed are named as the file names them', () => {
    const now = columnsOf(definition);
    expect(changedFields(now, columnsOf({ ...definition, provider: 'claude' }))).toEqual([]);
    const skill = { path: 's', files: { 'skill.md': 'x' } };
    expect(changedFields(now, columnsOf({ ...definition, prompt: 'x', check, skill }))).toEqual([
      'prompt',
      'check',
      'skill',
    ]);
  });

  test('an approval covers the command, its exit codes and its time, not their order', () => {
    const same = { ...check, findings_exit_codes: [0, 1, 1] };
    expect(approvalOf({ check: same })).toBe(approvalOf({ check }));
    for (const other of [
      { ...check, command: 'd' },
      { ...check, timeout_minutes: 11 },
      { ...check, findings_exit_codes: [0] },
      undefined,
    ]) {
      expect(checkVersionOf({ check: other })).not.toBe(checkVersionOf({ check }));
    }
  });
});

describe('where an automation runs is approved with its check', () => {
  const check = { command: 'c', findings_exit_codes: [0], timeout_minutes: 10 };
  const waits = (approvedCheck: string | null, runsIn: string, checkConfig: string | null) =>
    awaitsApproval({ source: 'repo', checkConfig, runsIn, approvedCheck });
  // As they were stored before there was a place to choose.
  const old = '{"command":"c","findings_exit_codes":[0],"timeout_minutes":10}';

  test.each([
    ['a check', old, JSON.stringify(check)],
    ['no check', 'null', null],
  ])('an old approval of %s stands for a worktree only', (_name, approval, config) => {
    expect(waits(approval, 'worktree', config)).toBe(false);
    expect(waits(approval, 'sandbox', config)).toBe(true);
  });

  test.each([check, null])('leaving a sandbox waits too', (of) => {
    const approval = approvalOf({ check: of, runsIn: 'sandbox' });
    const config = of && JSON.stringify(of);
    expect(waits(approval, 'sandbox', config)).toBe(false);
    expect(waits(approval, 'worktree', config)).toBe(true);
    expect(approvedOf(approval)).toEqual({ check: of, place: 'sandbox' });
  });

  test('what was approved before is read back', () => {
    expect(approvedOf(old)).toEqual({ check, place: 'worktree' });
    expect(approvedOf('null')).toEqual({ check: null, place: 'worktree' });
    expect(approvedOf(null)).toBeUndefined();
  });
});

describe('the plan', () => {
  const row = (id: string | null, path: string, more: Partial<KnownDefinition> = {}) => ({
    rowId: `row-${id ?? path}`,
    definitionId: id,
    path,
    version: id && `v-${id}`,
    error: null,
    removed: false,
    ...more,
  });
  const valid = (id: string, path: string, version = `v-${id}`): ReadFile => ({
    path,
    state: 'valid',
    definition: { id, name: id, schedule: '0 3 * * *', prompt: 'p' },
    sources: '{}',
    version,
  });
  const invalid = (path: string, id?: string): ReadFile => ({
    path,
    state: 'invalid',
    error: { id, message: 'bad' },
  });
  const brief = ({ writes, removed, dropped }: DefinitionsPlan) => ({
    writes: writes.map(
      ({ definitionId, path, error, valid: taken }) =>
        `${definitionId ?? '-'} ${path}${taken ? ' taken' : ''}${error ? ` ${error}` : ''}`,
    ),
    removed,
    dropped,
  });
  const nothing = { writes: [], removed: [], dropped: [] };
  const twice = 'the id "a" is in more than one file: a.yaml, b.yaml';

  test.each<[string, KnownDefinition[], ReadFile[], Partial<ReturnType<typeof brief>>]>([
    ['a new file', [], [valid('a', 'a.yaml')], { writes: ['a a.yaml taken'] }],
    [
      'nothing changed',
      [row('a', 'a.yaml')],
      [{ path: 'a.yaml', state: 'unchanged', id: 'a' }],
      {},
    ],
    [
      'another version',
      [row('a', 'a.yaml')],
      [valid('a', 'a.yaml', 'v2')],
      { writes: ['a a.yaml taken'] },
    ],
    [
      'a renamed file',
      [row('a', 'a.yaml')],
      [valid('a', 'b.yaml')],
      { writes: ['a b.yaml taken'] },
    ],
    [
      'an invalid file keeps what is in force',
      [row('a', 'a.yaml')],
      [invalid('a.yaml', 'a')],
      { writes: ['a a.yaml bad'] },
    ],
    [
      'one that says no id is known by its path',
      [row('a', 'a.yaml')],
      [invalid('a.yaml')],
      { writes: ['a a.yaml bad'] },
    ],
    [
      'the same error is not written again',
      [row('a', 'a.yaml', { error: 'bad' })],
      [invalid('a.yaml', 'a')],
      {},
    ],
    [
      'a corrected file',
      [row('a', 'a.yaml', { error: 'bad' })],
      [valid('a', 'a.yaml')],
      { writes: ['a a.yaml taken'] },
    ],
    ['a new file without an id', [], [invalid('x.yaml')], { writes: ['- x.yaml bad'] }],
    [
      'which then gets one',
      [row(null, 'x.yaml', { error: 'bad' })],
      [valid('a', 'x.yaml')],
      { writes: ['a x.yaml taken'], dropped: ['row-x.yaml'] },
    ],
    ['a removed file', [row('a', 'a.yaml')], [], { removed: ['row-a'] }],
    ['one removed before', [row('a', 'a.yaml', { removed: true })], [], {}],
    [
      'one that comes back',
      [row('a', 'a.yaml', { removed: true })],
      [valid('a', 'a.yaml')],
      { writes: ['a a.yaml taken'] },
    ],
    [
      'an id used twice: neither is taken',
      [row('a', 'b.yaml')],
      [valid('a', 'a.yaml'), valid('a', 'b.yaml')],
      { writes: [`- a.yaml ${twice}`, `a b.yaml ${twice}`] },
    ],
    [
      'another id in the same file is another automation',
      [row('a', 'a.yaml')],
      [valid('b', 'a.yaml')],
      { writes: ['b a.yaml taken'], removed: ['row-a'] },
    ],
  ])('%s', (_name, known, files, expected) => {
    expect(brief(planDefinitions(known, files))).toEqual({ ...nothing, ...expected });
  });
});
