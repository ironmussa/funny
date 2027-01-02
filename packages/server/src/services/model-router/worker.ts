/**
 * The model router's child process (openspec `auto-model-routing`): NVIDIA
 * Switchyard's CompositeRouter with a local difficulty classifier as its judge.
 *
 * It is a process of its own so that its memory (hundreds of MB) exists only
 * while Auto is used, and a crash of the native code never takes the server
 * with it. It reads the files `scripts/model-router/install.ts` put in the
 * directory given as its argument, and it reaches nothing outside the machine.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { errorMessage } from '@funny/shared/errors';
import { parseStoredJson } from '@funny/shared/json-validation';
import { z } from 'zod';

import { calibrate, classifierWindow } from './classifier-input.js';
import { routeRequestSchema, type RouteRequest, type WorkerMessage } from './protocol.js';

/**
 * Above this score the judge puts the thread on the capable tier. Measured on 23
 * sample tasks: ordinary ones score up to 0.35 and hard ones from 0.74.
 */
const CAPABLE_CUTOFF = 0.5;
const CLASSIFIER_THREADS = 2;

interface RouterOptions {
  targets: Record<'capable' | 'efficient' | 'classifier', string>;
  classifier: { classify_trigger: 'new_session'; fail_open: boolean; cutoff: number };
  stage: Record<'efficient_first' | 'capable_first', { threshold: number }>;
}

interface RouterModule {
  CompositeRouter: {
    create(options: RouterOptions): {
      route(
        messages: RouteRequest['messages'],
        options: { decide: () => Promise<object> },
      ): Promise<{ model: string }>;
    };
  };
}

const calibrationFile = z.object({ x: z.array(z.number()), y: z.array(z.number()) });
/** Only its outline: the vocabulary has hundreds of thousands of entries. */
const tokenizerFile = z.looseObject({ model: z.looseObject({}) });
/** `tokenizer.json`, which only its own library reads. */
type TokenizerFile = z.infer<typeof tokenizerFile>;

interface TokenizersModule {
  Tokenizer: new (
    tokenizer: TokenizerFile,
    config: Record<string, never>,
  ) => { encode(text: string, options: { add_special_tokens: boolean }): { ids: number[] } };
}

interface Tensor {
  dims: readonly number[];
}

interface OnnxModule {
  Tensor: new (type: 'int64', data: BigInt64Array, dims: number[]) => Tensor;
  InferenceSession: {
    create(
      path: string,
      options: { intraOpNumThreads: number; enableCpuMemArena: boolean },
    ): Promise<{
      run(feeds: Record<string, Tensor>): Promise<{ logits: { data: ArrayLike<number> } }>;
    }>;
  };
}

function send(message: WorkerMessage): void {
  process.send?.(message);
}

async function loadClassifier(dir: string): Promise<(prompt: string) => Promise<number>> {
  const files = join(dir, 'classifier');
  const read = <Schema extends z.ZodTypeAny>(schema: Schema, name: string) => {
    const parsed = parseStoredJson(schema, readFileSync(join(files, name), 'utf8'), name);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  };
  const { resolve } = createRequire(join(dir, 'package.json'));
  const installed = (name: string) => import(pathToFileURL(resolve(name)).href);
  // SAFETY: the installer pins the version of this package, whose exports these are.
  const onnx = (await installed('onnxruntime-node')) as OnnxModule;
  // SAFETY: the same; the version is pinned by the installer.
  const { Tokenizer } = (await installed('@huggingface/tokenizers')) as TokenizersModule;
  const calibration = read(calibrationFile, 'calibration.json');
  const tokenizer = new Tokenizer(read(tokenizerFile, 'tokenizer.json'), {});
  const session = await onnx.InferenceSession.create(join(files, 'model.onnx'), {
    intraOpNumThreads: CLASSIFIER_THREADS,
    enableCpuMemArena: false,
  });

  return async (prompt) => {
    const ids = classifierWindow(tokenizer.encode(prompt, { add_special_tokens: false }).ids);
    const tensor = (values: number[]) =>
      new onnx.Tensor('int64', BigInt64Array.from(values.map(BigInt)), [1, values.length]);
    const { logits } = await session.run({
      input_ids: tensor(ids),
      attention_mask: tensor(ids.map(() => 1)),
    });
    return calibrate(1 / (1 + Math.exp(-Number(logits.data[0]))), calibration);
  };
}

async function loadRouter(dir: string) {
  const entry = pathToFileURL(join(dir, 'switchyard', 'index.js')).href;
  // SAFETY: the installer copies the binding built from the pinned Switchyard commit.
  const { CompositeRouter } = (await import(entry)) as RouterModule;
  return CompositeRouter.create({
    targets: { capable: 'capable', efficient: 'efficient', classifier: 'local' },
    classifier: {
      // Not `user_turn`: that one drops the tool results before the newest user
      // message, and a turn always starts with one, so an agent that was stuck
      // would never move up. Each call carries no state, so each one is judged.
      classify_trigger: 'new_session',
      fail_open: false,
      cutoff: CAPABLE_CUTOFF,
    },
    stage: {
      efficient_first: { threshold: 0.5 },
      // No signal reaches 1: a thread never moves down, which would drop the
      // provider's prompt cache to save on the turns that are already cheap.
      capable_first: { threshold: 1 },
    },
  });
}

async function main(dir: string): Promise<void> {
  const [score, router] = await Promise.all([loadClassifier(dir), loadRouter(dir)]);

  const route = async ({ prompt, messages, pinned }: RouteRequest) => {
    const difficulty = await score(prompt);
    const capable = pinned ? 1 : difficulty;
    const selected = capable > CAPABLE_CUTOFF ? 'capable' : 'efficient';
    const data = { selected, probabilities: { capable, efficient: 1 - capable } };
    const { model } = await router.route(messages, {
      decide: async () => ({ answers: { route: { value: { type: 'choice', data } } } }),
    });
    return {
      tier: model === 'capable' ? ('capable' as const) : ('efficient' as const),
      difficulty,
    };
  };

  process.on('message', (raw) => {
    const request = routeRequestSchema.safeParse(raw);
    if (!request.success) return;
    const { id } = request.data;
    route(request.data)
      .then((verdict) => send({ kind: 'verdict', id, verdict }))
      .catch((error) => send({ kind: 'refused', id, message: errorMessage(error) }));
  });
  // The server is gone: nobody is left to answer.
  process.on('disconnect', () => process.exit(0));
  // Parsing the tokenizer's vocabulary leaves over 100 MB of garbage behind.
  Bun.gc(true);
  send({ kind: 'ready' });
}

main(process.argv[2] ?? '').catch((error) => {
  send({ kind: 'failed', message: errorMessage(error) });
  process.exit(1);
});
