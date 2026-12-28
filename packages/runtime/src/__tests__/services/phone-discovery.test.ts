/** The phones adb discovers on the network (openspec `device-connect-phone`, D5). */
import { describe, expect, test } from 'bun:test';

import { errAsync, okAsync } from 'neverthrow';

import {
  canDiscoverPhones,
  parseMdnsServices,
} from '../../services/device-automation/phone-discovery.js';

describe('parseMdnsServices', () => {
  test('reads what adb 37.0.1 prints, and skips what it does not know', () => {
    const output = [
      'List of discovered mdns services',
      'studio-parsertest\t_adb-tls-pairing._tcp\t192.168.1.5:45454',
      'adb-R58M1-Ab1cd2 (2)\t_adb-tls-connect._tcp.\t192.168.1.5:41235',
      'old-phone\t_adb._tcp\t192.168.1.6:5555',
      'elsewhere\t_adb-tls-connect._tcp\t8.8.8.8:41235',
      'no-address\t_adb-tls-connect._tcp',
      '* daemon started successfully',
      '',
    ].join('\n');
    expect(parseMdnsServices(output)).toEqual([
      { name: 'studio-parsertest', kind: 'pairing', address: '192.168.1.5:45454' },
      { name: 'adb-R58M1-Ab1cd2 (2)', kind: 'connect', address: '192.168.1.5:41235' },
    ]);
  });

  test('discovery is on only when adb names its daemon', async () => {
    const answering = (text: string) => () => okAsync(text);
    expect(await canDiscoverPhones(answering('mdns daemon version [adb discovery 0.0.0]'))).toBe(
      true,
    );
    expect(await canDiscoverPhones(answering('ERROR: mdns daemon unavailable'))).toBe(false);
    expect(
      await canDiscoverPhones(() =>
        errAsync({ code: 'command-failed', message: 'unknown command mdns' }),
      ),
    ).toBe(false);
  });
});
