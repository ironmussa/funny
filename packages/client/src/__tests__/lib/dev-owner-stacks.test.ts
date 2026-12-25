import { afterEach, expect, test } from 'bun:test';

import {
  __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE as reactInternals,
  createElement,
} from 'react';

import { stopOwnerStacks } from '@/lib/dev-owner-stacks';

const COUNTER = 'recentlyCreatedOwnerStacks';

afterEach(() => {
  Object.defineProperty(reactInternals ?? {}, COUNTER, {
    configurable: true,
    writable: true,
    value: 0,
  });
});

const stackOf = (type: string) =>
  Object.getOwnPropertyDescriptor(createElement(type), '_debugStack')?.value;

// Fails when a React upgrade moves the counter: the stacks would be back.
test('React takes no stack per element once stopped, even after its reset', () => {
  expect(stackOf('i')).not.toBe(stackOf('b'));
  expect(stopOwnerStacks()).toBe(true);
  Reflect.set(reactInternals ?? {}, COUNTER, 0);
  expect(stackOf('i')).toBe(stackOf('b'));
});

test('a React without the counter is left alone', () => {
  expect(stopOwnerStacks({})).toBe(false);
});
