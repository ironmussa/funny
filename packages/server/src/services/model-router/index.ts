/**
 * @domain subdomain: Agent Execution
 * @domain subdomain-type: supporting
 * @domain type: app-service
 * @domain layer: application
 *
 * The server's model router: where its files are, and the one engine process.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentModel } from '@funny/shared';

import { DATA_DIR } from '../../lib/data-dir.js';
import { createRouterEngine, type RouterEngine } from './engine.js';
import { previousTier, recentToolCalls } from './history.js';
import { chooseModel } from './service.js';

export { recordRoutedModel } from './history.js';

/** Beside this file in the sources; built next to the bundle (`build.ts`). */
const WORKER_FILES = ['worker.ts', 'model-router-worker.js'];
const INSTALLED_FILES = [
  ['classifier', 'model.onnx'],
  ['switchyard', 'switchyard.node'],
];

/** Where `scripts/model-router/install.ts` puts the files funny does not ship. */
function installDir(): string {
  return process.env.FUNNY_MODEL_ROUTER_DIR || join(DATA_DIR, 'model-router');
}

function workerPath(): string | undefined {
  return WORKER_FILES.map((name) => join(import.meta.dir, name)).find((path) => existsSync(path));
}

/** Whether this server can choose models: what the `auto` option is offered on. */
export function modelRouterInstalled(): boolean {
  const dir = installDir();
  return (
    workerPath() !== undefined && INSTALLED_FILES.every((file) => existsSync(join(dir, ...file)))
  );
}

let engine: RouterEngine | null = null;

function installedEngine(): RouterEngine | null {
  if (!modelRouterInstalled()) return null;
  const worker = workerPath();
  if (!engine && worker) {
    engine = createRouterEngine({ workerPath: worker, installDir: installDir() });
  }
  return engine;
}

/** The model this turn of a thread set to `auto` runs on. */
export function chooseThreadModel(threadId: string, prompt: string): Promise<AgentModel> {
  return chooseModel({ engine: installedEngine, previousTier, recentToolCalls }, threadId, prompt);
}
