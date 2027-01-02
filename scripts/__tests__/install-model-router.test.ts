import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { testSuiteEnv } from '../test-env';

const SCRIPT = join(import.meta.dir, '../model-router/install.ts');
let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'funny-router-install-'));
  const files = [
    'switchyard/dist/switchyard.node',
    'classifier/model.onnx',
    'classifier/tokenizer.json',
    'classifier/calibration.json',
    'classifier/LICENSE',
    'classifier/NOTICE',
  ];
  for (const file of files) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), '');
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Stops at the check of the folder, before anything is downloaded. */
function install(args: string[], env: Record<string, string> = {}) {
  const sources = [
    '--switchyard',
    join(dir, 'switchyard'),
    '--classifier',
    join(dir, 'classifier'),
  ];
  return spawnSync(process.execPath, [SCRIPT, ...sources, ...args], {
    encoding: 'utf8',
    env: { ...testSuiteEnv(process.env), ...env },
  });
}

/** Someone's folder that looks like an installed router. */
function foreignFolder(name: string): string {
  const folder = join(dir, name);
  mkdirSync(join(folder, 'classifier'), { recursive: true });
  writeFileSync(join(folder, 'notes.txt'), 'mine');
  return folder;
}

test('a folder this script did not make is never replaced', () => {
  const target = foreignFolder('mine');
  const result = install(['--to', target]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('did not make it');
  expect(existsSync(join(target, 'notes.txt'))).toBe(true);

  const building = foreignFolder('new.installing');
  expect(install(['--to', join(dir, 'new')]).status).toBe(1);
  expect(existsSync(join(building, 'notes.txt'))).toBe(true);
});

test('a classifier without its license and notices is refused', () => {
  rmSync(join(dir, 'classifier/NOTICE'));
  const result = install(['--to', join(dir, 'new')]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(join(dir, 'classifier/NOTICE'));
});

test('without --to it goes where the server looks', () => {
  const own = foreignFolder('own');
  const central = foreignFolder('central/model-router');
  expect(install([], { FUNNY_MODEL_ROUTER_DIR: own }).stderr).toContain(own);
  const env = { FUNNY_DATA_DIR: '', FUNNY_CENTRAL_DATA_DIR: join(dir, 'central') };
  expect(install([], { ...env, FUNNY_MODEL_ROUTER_DIR: '' }).stderr).toContain(central);
});
