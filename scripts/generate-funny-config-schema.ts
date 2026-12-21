// Writes the JSON Schema of `.funny.json` from its zod schema, so editors can
// complete and check the file (`"$schema"` in it). `--check` fails when the
// committed file is out of date instead of writing it.
//
//   bun scripts/generate-funny-config-schema.ts [--check]
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';

import { funnyConfigJsonSchema } from '../packages/shared/src/funny-config-schema';

const OUT = resolve(import.meta.dir, '../packages/shared/funny.schema.json');
const schema = funnyConfigJsonSchema();

/** The committed schema as compact JSON, or '' when missing or not JSON. Formatting is `bun fmt`'s. */
function committed(): string {
  try {
    return JSON.stringify(JSON.parse(readFileSync(OUT, 'utf-8')));
  } catch {
    return '';
  }
}

if (process.argv.includes('--check')) {
  if (committed() !== JSON.stringify(schema)) {
    console.error(`${OUT} is out of date: run bun scripts/generate-funny-config-schema.ts`);
    process.exit(1);
  }
  console.log('funny.schema.json is up to date');
} else {
  writeFileSync(OUT, `${JSON.stringify(schema, null, 2)}\n`);
  Bun.spawnSync(['bun', 'fmt', OUT], { stdout: 'ignore', stderr: 'inherit' });
  console.log(`wrote ${OUT}`);
}
