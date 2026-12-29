import { describe, expect, test } from 'bun:test';

import type { AgentDefinition } from '@funny/shared';

import { stepAgentOptions } from '../compiler/index.js';

const agent: AgentDefinition = {
  name: 'reviewer',
  label: 'Reviewer',
  systemPrompt: '',
  provider: 'claude',
  model: 'opus',
  permissionMode: 'plan',
  allowedTools: ['Read'],
  disallowedTools: ['Bash'],
};

type StepOptions = Parameters<typeof stepAgentOptions>[0];

function resolved(step: StepOptions) {
  const resolution = stepAgentOptions(step);
  if (!resolution.ok) throw new Error(resolution.error);
  return resolution.options;
}

describe('stepAgentOptions', () => {
  test("a named agent's mode, model and lists are used when the step names none", () => {
    expect(resolved({ agent })).toMatchObject({
      model: 'opus',
      permissionMode: 'plan',
      allowedTools: ['Read'],
      disallowedTools: ['Bash'],
    });
  });

  test('a step adds to what its agent and its flow deny, and never takes from it', () => {
    const options = resolved({
      agent,
      disallowedTools: ['Edit'],
      defaults: { disallowedTools: ['WebFetch', 'Bash'] },
    });
    expect(options.disallowedTools).toEqual(['Edit', 'Bash', 'WebFetch']);
  });

  test("the flow's defaults apply without an agent, effort included", () => {
    expect(
      resolved({ defaults: { model: 'haiku', effort: 'low', permissionMode: 'plan' } }),
    ).toMatchObject({ model: 'haiku', effort: 'low', permissionMode: 'plan' });
  });

  test.each(['ask', 'confirmEdit', 'bypassPermissions'])('mode %s fails the step', (mode) => {
    expect(stepAgentOptions({ agent: { ...agent, permissionMode: mode as never } })).toMatchObject({
      ok: false,
      error: expect.stringContaining(mode),
    });
  });
});
