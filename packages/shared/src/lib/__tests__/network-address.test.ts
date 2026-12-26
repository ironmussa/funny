import { describe, expect, test } from 'bun:test';

import { addressScope, mayCarryCredentials } from '../network-address.js';

describe('addressScope', () => {
  test.each([
    ['8.8.8.8', 'public'],
    ['172.32.0.1', 'public'],
    ['100.128.0.1', 'public'],
    ['10.1.2.3', 'private'],
    ['100.64.0.1', 'private'],
    ['127.0.0.1', 'private'],
    ['255.255.255.255', 'private'],
    ['169.254.169.254', 'metadata'],
    ['0.0.0.0', 'metadata'],
    ['2606:4700::1111', 'public'],
    ['::1', 'private'],
    ['::', 'private'],
    ['fd12:3456::1', 'private'],
    ['fe80::1%eth0', 'metadata'],
    ['febf::1', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    // The same IPv4 address, as text and as the URL parser writes it.
    ['::ffff:127.0.0.1', 'private'],
    ['[::ffff:7f00:1]', 'private'],
    ['::ffff:a9fe:a9fe', 'metadata'],
    ['0:0:0:0:0:ffff:7f00:1', 'private'],
    ['::7f00:1', 'private'],
    ['64:ff9b::a9fe:a9fe', 'metadata'],
    ['2002:7f00:1::', 'private'],
    ['::ffff:808:808', 'public'],
  ])('%s is %s', (address, scope) => {
    expect(addressScope(address)).toBe(scope as ReturnType<typeof addressScope>);
  });

  test.each(['example.com', '1.2.3', '1.2.3.256', '1::2::3', ':::', '12345::', ''])(
    '%p is not an address',
    (text) => {
      expect(addressScope(text)).toBeNull();
    },
  );
});

describe('mayCarryCredentials', () => {
  test.each([
    ['https://mcp.example.com/mcp', true],
    ['http://localhost:3000/mcp', true],
    ['http://127.0.0.1:1/mcp', true],
    ['http://[::1]:1/mcp', true],
    ['http://mcp.example.com/mcp', false],
    ['http://127.example.com/mcp', false],
    ['http://192.168.1.4/mcp', false],
    ['ftp://localhost/', false],
    ['not a url', false],
  ])('%s: %s', (url, expected) => {
    expect(mayCarryCredentials(url)).toBe(expected);
  });
});
