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

import { DATA_DIR } from '../../lib/data-dir.js';
import { getAutoModelLevels } from '../profile-service.js';
import { createRouterEngine, type RouterEngine } from './engine.js';
import { previousLevel, recentToolCalls, recordRoutedModel, routedThread } from './history.js';
import { routeTurn, type Routed, type ThreadModelRequest } from './service.js';
import { lastTurn, startTurn } from './turn-log.js';

export { endTurn } from './turn-log.js';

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

/** Whether this server can judge a message itself, when the runner's judge did not. */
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

/** The provider and model this turn of a thread set to the automatic model runs on. */
export function chooseThreadModel(request: ThreadModelRequest): Promise<Routed> {
  return routeTurn(
    {
      engine: installedEngine,
      thread: routedThread,
      levels: getAutoModelLevels,
      previousLevel,
      lastTurn,
      recentToolCalls,
      recordModel: recordRoutedModel,
      startTurn,
    },
    request,
  );
}
