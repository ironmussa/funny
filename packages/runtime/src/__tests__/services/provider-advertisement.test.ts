import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

const warn = vi.fn();
mock.module('../../lib/logger.js', () => ({ log: { warn, info: vi.fn() } }));

import {
  advertiseProviderState,
  configureProviderAdvertisement,
} from '../../services/provider-advertisement.js';

describe('advertising the provider state outside a connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configureProviderAdvertisement(null);
  });

  test('a runner with no server connection sends nothing and warns of nothing', async () => {
    await advertiseProviderState();
    expect(warn).not.toHaveBeenCalled();
  });

  test('sends through the configured sender', async () => {
    const send = vi.fn(async () => true);
    configureProviderAdvertisement(send);
    await advertiseProviderState();
    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([
    ['refused', async () => false],
    [
      'failed',
      async () => {
        throw new Error('network down');
      },
    ],
  ])('a %s advertisement is a warning, never a rejection', async (_name, send) => {
    configureProviderAdvertisement(send);
    await expect(advertiseProviderState()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
