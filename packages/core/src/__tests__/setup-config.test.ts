/**
 * `setupWorktree` and what is in `.funny.json`: an invalid file is reported on
 * the thread instead of giving a worktree with no setup, and `envFiles` are
 * copied even when no port is written to them.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { loadProjectConfig, setupWorktree, type SetupProgressFn } from '../ports/index.js';

let root: string;
let project: string;
let worktree: string;

const writeProjectFile = (rel: string, text: string) => {
  const path = join(project, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
const config = (value: unknown) => writeProjectFile('.funny.json', JSON.stringify(value));
const read = (rel: string) => readFileSync(join(worktree, rel), 'utf-8');

function recordSteps() {
  const steps: { step: string; label: string; status: string; error?: string }[] = [];
  const onProgress: SetupProgressFn = (step, label, status, error) =>
    steps.push({ step, label, status, error });
  return { steps, onProgress };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'setup-config-'));
  project = join(root, 'project');
  worktree = join(root, 'worktree');
  mkdirSync(project);
  mkdirSync(worktree);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('an invalid .funny.json', () => {
  test('fails the setup with its errors and runs no command', async () => {
    // One wrong type used to make funny drop the whole file without a word.
    config({ postCreate: ['bun install', 3], envFiles: '.env' });
    const ran: string[] = [];
    const { steps, onProgress } = recordSteps();

    const result = (
      await setupWorktree(project, worktree, onProgress, { run: async (cmd) => void ran.push(cmd) })
    )._unsafeUnwrap();

    expect(ran).toEqual([]);
    expect(result.postCreateErrors).toHaveLength(1);
    expect(result.postCreateErrors[0]).toContain('.funny.json is ignored');
    expect(result.postCreateErrors[0]).toContain('envFiles');
    expect(result.postCreateErrors[0]).toContain('postCreate[1]');
    expect(steps).toContainEqual(expect.objectContaining({ step: 'config', status: 'failed' }));
  });

  test('bad JSON is named as such', () => {
    writeProjectFile('.funny.json', '{ "postCreate": [ }');
    const loaded = loadProjectConfig(project);
    expect(loaded.found).toBe(true);
    expect(loaded.config).toBeNull();
    expect(loaded.errors[0]).toStartWith('invalid JSON');
  });

  test('no file is not an error', () => {
    expect(loadProjectConfig(project)).toEqual({
      found: false,
      config: null,
      errors: [],
      warnings: [],
    });
  });
});

test('a warning shows on the step and the rest of the file runs', async () => {
  config({ postcreate: ['x'], postCreate: ['bun install'] });
  const ran: string[] = [];
  const { steps, onProgress } = recordSteps();

  const result = (
    await setupWorktree(project, worktree, onProgress, { run: async (cmd) => void ran.push(cmd) })
  )._unsafeUnwrap();

  expect(ran).toEqual(['bun install']);
  expect(result.postCreateErrors).toEqual([]);
  const step = steps.find((s) => s.step === 'config');
  expect(step?.status).toBe('completed');
  expect(step?.label).toContain('did you mean "postCreate"');
});

describe('envFiles', () => {
  test('are copied without portGroups', async () => {
    // Regression: envFiles only did something together with portGroups.
    writeProjectFile('.env', 'SECRET=1\n');
    writeProjectFile('packages/api/.env', 'API_KEY=2\n');
    config({ envFiles: ['.env', 'packages/api/.env', 'missing/.env'] });

    await setupWorktree(project, worktree);

    expect(read('.env')).toBe('SECRET=1\n');
    expect(read('packages/api/.env')).toBe('API_KEY=2\n');
    expect(existsSync(join(worktree, 'missing/.env'))).toBe(false);
  });

  test('a file without a port variable is copied as it is; one with it gets the port', async () => {
    writeProjectFile('.env', 'PORT=3000\nNAME=a\n');
    writeProjectFile('other/.env', 'TOKEN=x\n');
    config({
      envFiles: ['.env', 'other/.env'],
      portGroups: [{ name: 'web', basePort: 41_800, envVars: ['PORT'] }],
    });

    await setupWorktree(project, worktree, undefined, { isPortAvailable: async () => true });

    expect(read('other/.env')).toBe('TOKEN=x\n');
    expect(read('.env')).toContain('NAME=a');
    expect(read('.env')).toMatch(/PORT=418\d\d/);
  });

  test('a file the worktree has is kept', async () => {
    writeProjectFile('.env', 'FROM=project\n');
    writeFileSync(join(worktree, '.env'), 'FROM=worktree\n');
    config({ envFiles: ['.env'] });

    await setupWorktree(project, worktree);

    expect(read('.env')).toBe('FROM=worktree\n');
  });

  test('a path out of the checkout is not copied', async () => {
    // project/../leak.env exists; the worktree's ../leak.env would be root/nested/leak.env.
    writeFileSync(join(root, 'leak.env'), 'OUT=1\n');
    const nested = join(root, 'nested', 'worktree');
    mkdirSync(nested, { recursive: true });
    config({ envFiles: ['../leak.env'] });

    await setupWorktree(project, nested);

    expect(existsSync(join(root, 'nested', 'leak.env'))).toBe(false);
  });
});
