import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { parseWorkflowYaml } from '../parse.js';

const WIKI = new URL(
  '../../../../openwiki/architecture/pipelines-and-automation.md',
  import.meta.url,
);

test('every workflow example of the wiki is a valid workflow without warnings', () => {
  const page = readFileSync(WIKI, 'utf8');
  const examples = [...page.matchAll(/^( *)```yaml workflow\n([\s\S]*?)^\1```/gm)].map(
    ([, indent, yaml]) => yaml!.replaceAll(new RegExp(`^${indent}`, 'gm'), ''),
  );
  expect(examples.length).toBeGreaterThanOrEqual(2);
  for (const yaml of examples) {
    expect(parseWorkflowYaml(yaml, yaml)).toMatchObject({ ok: true, warnings: [] });
  }
});
