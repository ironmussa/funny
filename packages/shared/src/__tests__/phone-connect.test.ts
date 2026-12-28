import { describe, expect, test } from 'bun:test';

import { isPhoneAddress, phonePairingStartSchema, phoneTransport } from '../phone-connect';

describe('isPhoneAddress', () => {
  test.each([
    '192.168.1.5:37123',
    '10.0.0.2:1',
    '172.31.255.1:65535',
    '100.101.102.103:5555',
    '169.254.3.4:40000',
    '[fd12:3456::1]:37123',
    '[fe80::1%wlan0]:37123',
  ])('accepts %s', (address) => expect(isPhoneAddress(address)).toBe(true));

  test.each([
    ['a public IP', '8.8.8.8:5555'],
    ['a public IP beside a private range', '172.32.0.1:5555'],
    ['a public IP beside the shared range', '100.128.0.1:5555'],
    ['a public IPv6', '[2606:4700::1111]:5555'],
    ['a public IPv4 inside an IPv6', '[::ffff:8.8.8.8]:5555'],
    ['a host name', 'phone.local:5555'],
    ['localhost', 'localhost:5555'],
    ['loopback', '127.0.0.1:5555'],
    ['IPv6 loopback', '[::1]:5555'],
    ['every interface', '0.0.0.0:5555'],
    ['the metadata service', '169.254.169.254:80'],
    ['the metadata service on IPv6', '[fd00:ec2::254]:80'],
    ['an octal part', '010.8.8.8:5555'],
    ['a part above 255', '192.168.1.256:5555'],
    ['no port', '192.168.1.5'],
    ['port 0', '192.168.1.5:0'],
    ['a port above 65535', '192.168.1.5:65536'],
    ['a leading dash', '-s192.168.1.5:5555'],
    ['an option', '--help'],
    ['something after the port', '192.168.1.5:5555 -x'],
    ['a line break', '192.168.1.5:5555\n'],
    ['IPv6 without brackets', 'fe80::1:5555'],
    ['a zone with a space', '[fe80::1%a b]:5555'],
  ])('refuses %s', (_what, address) => expect(isPhoneAddress(address)).toBe(false));
});

describe('phonePairingStartSchema', () => {
  const code = { method: 'code', address: '192.168.1.5:37123', code: '123456' };

  test('accepts a QR code, and a code with or without where to connect', () => {
    const accepted = [
      { method: 'qr' },
      code,
      { ...code, connectAddress: '192.168.1.5:41235' },
      { ...code, address: ' 192.168.1.5:37123 ' },
    ];
    for (const body of accepted) {
      expect(phonePairingStartSchema.safeParse(body).success).toBe(true);
    }
  });

  test('refuses a code that is not six digits, and a public address in either field', () => {
    const refused = [
      { ...code, code: '12345' },
      { ...code, code: '12345\n6' },
      { ...code, address: '8.8.8.8:5555' },
      { ...code, connectAddress: 'example.com:5555' },
      { method: 'code' },
      {},
    ];
    for (const body of refused) {
      expect(phonePairingStartSchema.safeParse(body).success).toBe(false);
    }
  });
});

test('phoneTransport tells a Wi-Fi serial from a USB one', () => {
  expect(phoneTransport('R58M12345AB')).toBe('usb');
  expect(phoneTransport('192.168.1.5:41235')).toBe('wifi');
  expect(phoneTransport('adb-R58M12345AB-Ab1cd2._adb-tls-connect._tcp')).toBe('wifi');
  expect(phoneTransport('adb-R58M12345AB-Ab1cd2 (2)._adb-tls-connect._tcp')).toBe('wifi');
});
