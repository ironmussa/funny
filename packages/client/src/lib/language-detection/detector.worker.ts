/**
 * Runs VS Code's language detection model (guesslang, TensorFlow.js) off the
 * main thread. The model and its weights are fetched on the first request.
 */
import { ModelOperations } from '@vscode/vscode-languagedetection';
import cpuBackendChunk, {
  type WebpackChunk,
} from '@vscode/vscode-languagedetection/dist/lib/979.js';
/* eslint-disable import/default -- Vite's `?url` query gives a default-exported URL. */
import weightsUrl from '@vscode/vscode-languagedetection/model/group1-shard1of1.bin?url';
import modelJsonUrl from '@vscode/vscode-languagedetection/model/model.json?url';
/* eslint-enable import/default */

import type { DetectionRequest, DetectionResponse } from './protocol';

/** Candidates sent back: enough for the caller to compare the first two. */
const TOP_RESULTS = 3;

// The library is a webpack bundle that loads its CPU backend on the first run
// with Node's `require("./979.js")`. A worker has no `require`: answer that one
// chunk, bundled here, and nothing else.
function requireBundledChunk(path: string): WebpackChunk {
  if (path === './979.js') return cpuBackendChunk;
  throw new Error(`language detection: unexpected require(${path})`);
}
Object.defineProperty(globalThis, 'require', { value: requireBundledChunk });

/** Fetches a model file; a failed response rejects, so the run reports an error. */
async function fetchModelFile(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`language detection: ${url} answered ${response.status}`);
  }
  return response;
}

const model = new ModelOperations({
  modelJsonLoaderFunc: async () => (await fetchModelFile(modelJsonUrl)).json(),
  weightsLoaderFunc: async () => (await fetchModelFile(weightsUrl)).arrayBuffer(),
});

function reply(response: DetectionResponse) {
  globalThis.postMessage(response);
}

globalThis.addEventListener('message', (event: MessageEvent<DetectionRequest>) => {
  const { id, content } = event.data;
  model.runModel(content).then(
    (results) => reply({ id, results: results.slice(0, TOP_RESULTS) }),
    (error: Error) => reply({ id, error: String(error) }),
  );
});
