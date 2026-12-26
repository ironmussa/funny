import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { YAML } from 'bun';

import { repoAutomationFile } from '../../packages/shared/src/contracts/automations';

const ROOT = join(import.meta.dir, '..', '..');
const FOLDER = join(ROOT, '.funny', 'automations');
const files = readdirSync(FOLDER).filter((name) => name.endsWith('.yaml'));
const read = (name: string) =>
  repoAutomationFile.parse(YAML.parse(readFileSync(join(FOLDER, name), 'utf8')));

test.each(files)('%s is valid, has the name of its id and a script that exists', (name) => {
  const { id, check } = read(name);
  expect(`${id}.yaml`).toBe(name);
  const script = /\bscripts\/[\w-]+\.ts\b/.exec(check?.command ?? '')?.[0];
  if (script) expect(existsSync(join(ROOT, script))).toBe(true);
});

test('no two start at the same time, since they run on one machine', () => {
  const schedules = files.map((name) => read(name).schedule);
  expect(new Set(schedules).size).toBe(schedules.length);
});
