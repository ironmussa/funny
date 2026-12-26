import { describe, expect, test } from 'bun:test';

import { withBotLogins } from '../../routes/github/helpers.js';

describe('withBotLogins', () => {
  test('gives a bot its REST login at any depth, and leaves users alone', () => {
    const answer = {
      search: {
        nodes: [
          { number: 780, author: { __typename: 'Bot', login: 'funny-localhost-1' } },
          { number: 680, author: { __typename: 'User', login: 'octo' } },
          { number: 1, author: null },
        ],
      },
    };
    expect(withBotLogins(answer)).toEqual({
      search: {
        nodes: [
          { number: 780, author: { __typename: 'Bot', login: 'funny-localhost-1[bot]' } },
          { number: 680, author: { __typename: 'User', login: 'octo' } },
          { number: 1, author: null },
        ],
      },
    });
  });

  test('does not add the suffix twice', () => {
    const bot = { __typename: 'Bot', login: 'dependabot[bot]' };
    expect(withBotLogins(bot)).toEqual(bot);
  });
});
