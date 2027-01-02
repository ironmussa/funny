/**
 * Puts the files the Auto model needs in a funny server's data directory
 * (openspec `auto-model-routing`). funny ships none of them: without this step
 * a server has no Auto, and nothing else changes.
 *
 *   bun scripts/model-router/install.ts --switchyard <dir> --classifier <dir> [--to <dir>]
 *
 * `--switchyard`: `bindings/typescript` of a built NVIDIA-NeMo/Switchyard.
 * `--classifier`: what `export-classifier.py` wrote.
 * `--to`: defaults to where the server looks: `FUNNY_MODEL_ROUTER_DIR`, or
 * `model-router` in its data directory.
 *
 * How to build both: docs/guides/auto-model.md.
 */
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

/** Its license and notices travel with it, as Apache-2.0 asks. */
const CLASSIFIER_FILES = ['model.onnx', 'tokenizer.json', 'calibration.json', 'LICENSE', 'NOTICE'];
const DEPENDENCIES = { '@huggingface/tokenizers': '0.3.0', 'onnxruntime-node': '1.31.1' };

const { values } = parseArgs({
  options: {
    switchyard: { type: 'string' },
    classifier: { type: 'string' },
    to: { type: 'string' },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!values.switchyard || !values.classifier) {
  fail('usage: install.ts --switchyard <dir> --classifier <dir> [--to <dir>]');
}
const switchyard = resolve(values.switchyard);
const classifier = resolve(values.classifier);
// As the server finds it (`server/src/lib/data-dir.ts`, `services/model-router/index.ts`).
const dataDir =
  process.env.FUNNY_DATA_DIR || process.env.FUNNY_CENTRAL_DATA_DIR || join(homedir(), '.funny');
const target = resolve(
  values.to || process.env.FUNNY_MODEL_ROUTER_DIR || join(dataDir, 'model-router'),
);

const needed = [
  join(switchyard, 'dist', 'switchyard.node'),
  ...CLASSIFIER_FILES.map((name) => join(classifier, name)),
];
const missing = needed.filter((path) => !existsSync(path));
if (missing.length > 0) fail(`Missing:\n${missing.join('\n')}`);

/** Written by this script alone, so only a folder it made is ever replaced. */
const MARKER = '.funny-model-router';
const building = `${target}.installing`;
// Both are deleted below: a mistyped `--to` must not cost someone's folder.
for (const dir of [target, building]) {
  if (existsSync(dir) && !existsSync(join(dir, MARKER))) {
    fail(`${dir} exists and this script did not make it. Move it away, or choose another --to.`);
  }
}

// Built beside the target and renamed, so a server never reads half of it.
rmSync(building, { recursive: true, force: true });
mkdirSync(join(building, 'classifier'), { recursive: true });
writeFileSync(join(building, MARKER), '');
cpSync(join(switchyard, 'dist'), join(building, 'switchyard'), { recursive: true });
// Apache-2.0: the license and notices travel with the binary.
for (const name of ['LICENSE', 'NOTICE']) {
  cpSync(join(switchyard, name), join(building, 'switchyard', name));
}
for (const name of CLASSIFIER_FILES) {
  cpSync(join(classifier, name), join(building, 'classifier', name));
}
writeFileSync(
  join(building, 'package.json'),
  `${JSON.stringify({ private: true, type: 'module', dependencies: DEPENDENCIES }, null, 2)}\n`,
);
const install = Bun.spawnSync([process.execPath, 'install'], {
  cwd: building,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (!install.success) fail('Could not install the classifier runtime');

rmSync(target, { recursive: true, force: true });
renameSync(building, target);
console.log(`Auto is installed in ${target}. Reload funny to see it in the model picker.`);
