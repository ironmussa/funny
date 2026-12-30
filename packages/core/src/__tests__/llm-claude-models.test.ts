import { afterEach, describe, expect, spyOn, test, type Mock } from 'bun:test';

import { LLMApiProcess } from '../agents/llm/llm-api-process.js';
import { ModelFactory } from '../agents/llm/model-factory.js';
import type { CLIMessage, CLIResultMessage } from '../agents/types.js';

let fetchSpy: Mock<typeof fetch> | undefined;
afterEach(() => fetchSpy?.mockRestore());

describe('Claude short names of the LLM API providers', () => {
  describe.each(['anthropic', 'openai'])('%s', (provider) => {
    test.each([
      ['sonnet-5.6', 'claude-sonnet-5-6'],
      ['haiku-5.5', 'claude-haiku-5-5'],
      ['sonnet', 'claude-sonnet-4-5-20250929'],
      ['haiku', 'claude-haiku-4-5-20251001'],
    ])('%s is %s', (name, id) => {
      expect(new ModelFactory().resolve(provider, name).modelId).toBe(id);
    });
  });
});

/** What a run that used 1M input and 2M output tokens on `model` reports as its cost. */
async function costOf(model: string): Promise<number> {
  fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    Response.json({
      choices: [{ message: { content: '{"status":"passed","findings":[],"fixes_applied":0}' } }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 2_000_000 },
    }),
  );
  const factory = new ModelFactory({
    anthropic: { baseURL: 'http://127.0.0.1:8317/v1', apiKey: 'key' },
  });
  const proc = new LLMApiProcess({ prompt: 'work', cwd: process.cwd(), model }, factory);
  const result = await new Promise<CLIResultMessage>((resolve, reject) => {
    proc.on('message', (msg: CLIMessage) => {
      if (msg.type === 'result') resolve(msg);
    });
    proc.on('error', reject);
    proc.start();
  });
  expect(result.subtype).toBe('success');
  return result.total_cost_usd;
}

describe('the cost of an LLM API run', () => {
  test.each([
    // $2 in, $10 out per million tokens
    ['sonnet-5.6', 22],
    ['claude-sonnet-5-6', 22],
    // $0.10 in, $0.50 out
    ['haiku-5.5', 1.1],
    ['claude-haiku-5-5', 1.1],
    // Every other model keeps its price.
    ['claude-opus-5-6', 165],
    ['claude-sonnet-4-6', 33],
    ['haiku', 2.75],
    ['claude-fable-5-2', 33],
  ])('%s costs $%d', async (model, cost) => {
    expect(await costOf(model)).toBeCloseTo(cost, 6);
  });
});
