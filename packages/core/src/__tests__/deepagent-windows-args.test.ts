import { describe, expect, test } from 'bun:test';

import { isUnsafeForCmd } from '../agents/deepagent-process.js';

describe('arguments of a Deep Agent started through the Windows shell', () => {
  test.each(['helper | calc', 'a&b', 'x > marker.txt', '%PATH%', 'a^b', 'a"b', 'a\r\nb'])(
    'refuses %j',
    (argument) => expect(isUnsafeForCmd(argument)).toBe(true),
  );

  test.each(['Code helper', 'openai:gpt-5', 'C:\\work\\my-app', './skills,./more_skills', '¿Qué?'])(
    'takes %j',
    (argument) => expect(isUnsafeForCmd(argument)).toBe(false),
  );
});
