import { describe, expect, test } from 'bun:test';

import { SDKClaudeProcess } from '../agents/sdk-claude.js';
import type { ClaudeProcessOptions, CLIMessage } from '../agents/types.js';
import { sdkMessage, sdkUserMessageText, type SdkWireFields } from './helpers/test-helpers.js';

// The open turn of a thread in a `queue` project takes a steer too (openspec
// thread-message-steer). The sequence was captured from the real CLI (SDK
// 0.3.358): `interrupt()` resolves, the cut turn ends with an
// `error_during_execution` result, and the redirected turn starts with an `init`.

const init = { type: 'system', subtype: 'init', session_id: 's1', tools: [] };
const cutResult = {
  type: 'result',
  subtype: 'error_during_execution',
  terminal_reason: 'aborted_tools',
  is_error: true,
};
const done = { type: 'result', subtype: 'success', is_error: false, result: 'redirected' };
const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' };

/** A process whose query is live, fed by hand in the order of its message loop. */
async function live(opts: Partial<ClaudeProcessOptions> = {}, interrupt = async () => {}) {
  const proc = new SDKClaudeProcess({ prompt: 'hi', cwd: '/tmp', ...opts });
  const input = proc['buildPromptInput']()[Symbol.asyncIterator]();
  await input.next();
  let interrupts = 0;
  const query = {
    interrupt: () => {
      interrupts += 1;
      return interrupt();
    },
  };
  Object.assign(proc, { activeQuery: query });
  const published: CLIMessage[] = [];
  proc.on('message', (msg: CLIMessage) => published.push(msg));
  return {
    proc,
    input,
    published,
    interrupts: () => interrupts,
    results: () => published.filter((msg) => msg.type === 'result'),
    receive: <F extends SdkWireFields>(fields: F) => {
      const msg = sdkMessage(fields);
      if (proc['screenCutTurn'](msg)) return;
      proc['trackInputLifetime'](msg);
      const translated = proc['translateMessage'](msg);
      if (translated) proc.emit('message', translated);
    },
  };
}

describe('steering the open turn of a Claude process', () => {
  test.each([false, true])(
    'the cut turn does not end the run and the prompt reaches the session (steerable: %p)',
    async (steerable) => {
      const run = await live({ steerable });
      run.receive(init);

      await run.proc.steerPrompt('stop and read this');
      run.receive(cutResult);
      run.receive(idle);

      expect(run.interrupts()).toBe(1);
      expect(run.results()).toEqual([]);
      expect(run.proc['inputClosed']).toBe(false);
      expect(sdkUserMessageText((await run.input.next()).value)).toBe('stop and read this');

      run.receive(init);
      run.receive(done);
      expect(run.results()).toHaveLength(1);
      expect(run.results()[0]).toMatchObject({ subtype: 'success', result: 'redirected' });
      // The one-shot session ends with the redirected turn, as it would have.
      expect(run.proc['inputClosed']).toBe(!steerable);
    },
  );

  test('a turn that ends by itself while it is steered does not end the run either', async () => {
    let confirm = () => {};
    const run = await live({}, () => new Promise<void>((resolve) => (confirm = resolve)));
    run.receive(init);
    const steered = run.proc.steerPrompt('one more thing');
    run.receive(done);
    confirm();
    await steered;

    expect(run.results()).toEqual([]);
    expect(sdkUserMessageText((await run.input.next()).value)).toBe('one more thing');
  });

  test('when the interrupt fails nothing is sent, and an end seen meanwhile is published', async () => {
    let refuse: (reason: Error) => void = () => {};
    const run = await live({}, () => new Promise<void>((_, reject) => (refuse = reject)));
    run.receive(init);
    const steered = run.proc.steerPrompt('lost?');
    run.receive(done);
    refuse(new Error('stream closed'));

    await expect(steered).rejects.toThrow('stream closed');
    expect(run.results()).toHaveLength(1);
    expect(run.proc['inputQueue']).toEqual([]);
    expect(run.proc['inputClosed']).toBe(true);
  });

  test.each([
    ['its turn has not started', () => {}],
    [
      'another steer is in progress',
      (run: Awaited<ReturnType<typeof live>>) => {
        run.receive(init);
        return run.proc.steerPrompt('first');
      },
    ],
    [
      'its input is closed',
      (run: Awaited<ReturnType<typeof live>>) => {
        run.receive(init);
        run.receive(done);
      },
    ],
  ] as const)('refuses while %s, without cutting anything', async (_why, before) => {
    const run = await live();
    await before(run);
    const cuts = run.interrupts();
    await expect(run.proc.steerPrompt('second')).rejects.toThrow('claude-live-unavailable');
    expect(run.interrupts()).toBe(cuts);
  });
});
