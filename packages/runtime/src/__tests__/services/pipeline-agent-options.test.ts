import { describe, expect, test } from 'bun:test';

import type { AgentDefinition } from '@funny/shared';

import { stepAgentOptions } from '../../services/pipeline-agent-options.js';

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

describe('stepAgentOptions', () => {
  test("a named agent's mode, model and lists are used when the step names none", () => {
    expect(stepAgentOptions({ agent })._unsafeUnwrap()).toMatchObject({
      model: 'opus',
      permissionMode: 'plan',
      allowedTools: ['Read'],
      disallowedTools: ['Bash'],
    });
  });

  test('a step adds to what its agent and its flow deny, and never takes from it', () => {
    const options = stepAgentOptions({
      agent,
      disallowedTools: ['Edit'],
      defaults: { disallowedTools: ['WebFetch', 'Bash'] },
    })._unsafeUnwrap();
    expect(options.disallowedTools).toEqual(['Edit', 'Bash', 'WebFetch']);
  });

  test("the flow's defaults apply without an agent, effort included", () => {
    expect(
      stepAgentOptions({
        defaults: { model: 'haiku', effort: 'low', permissionMode: 'plan' },
      })._unsafeUnwrap(),
    ).toMatchObject({ model: 'haiku', effort: 'low', permissionMode: 'plan' });
  });

  test.each(['ask', 'confirmEdit', 'bypassPermissions'])('mode %s fails the step', (mode) => {
    expect(
      stepAgentOptions({ agent: { ...agent, permissionMode: mode as never } })._unsafeUnwrapErr(),
    ).toContain(mode);
  });
});
