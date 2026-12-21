// Checks `.funny.json` files the way funny reads them, so a mistake shows here
// instead of as a worktree with no `.env`, no ports and no install.
//
//   bun scripts/check-funny-config.ts [file ...]    (default: ./.funny.json)
//
// Exit 1 when a file has an error: funny would ignore the WHOLE file. Warnings
// (a part funny ignores or replaces with a default) are printed and exit 0.
// The pre-commit hook runs it on a staged `.funny.json`.
import { existsSync, readFileSync } from 'fs';

import { checkFunnyProjectConfig } from '../packages/shared/src/funny-config-schema';

const files = process.argv.slice(2);
if (files.length === 0) files.push('.funny.json');

let failed = false;
for (const file of files) {
  if (!existsSync(file)) {
    console.error(`${file}: not found`);
    failed = true;
    continue;
  }
  const { errors, warnings } = checkFunnyProjectConfig(readFileSync(file, 'utf-8'));
  for (const error of errors) console.error(`${file}: error: ${error}`);
  for (const warning of warnings) console.warn(`${file}: warning: ${warning}`);
  if (errors.length > 0) {
    console.error(`${file}: funny ignores this whole file until the errors are fixed`);
    failed = true;
  } else if (warnings.length === 0) {
    console.log(`${file}: ok`);
  }
}
process.exit(failed ? 1 : 0);
