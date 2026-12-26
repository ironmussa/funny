// kill-port force-kills what these functions return, so a wrong PID here is
// somebody else's process.
import { describe, expect, test } from 'bun:test';

import { connectedPids, listeningPids, lsofPids } from '../kill-port-pids.js';

const OWN_PID = 9999;

/** Saved `netstat -ano` text, with the CRLF line ends Windows prints. */
const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1032',
  '  TCP    0.0.0.0:30030          0.0.0.0:0              LISTENING       5000',
  '  TCP    127.0.0.1:3003         0.0.0.0:0              LISTENING       4100',
  '  TCP    127.0.0.1:3003         127.0.0.1:51000        ESTABLISHED     4100',
  '  TCP    127.0.0.1:3003         127.0.0.1:51001        TIME_WAIT       0',
  '  TCP    127.0.0.1:3003         127.0.0.1:51002        ESTABLISHED     9999',
  '  TCP    127.0.0.1:51000        127.0.0.1:3003         ESTABLISHED     4200',
  '  TCP    127.0.0.1:51003        127.0.0.1:30030        ESTABLISHED     4300',
  '  TCP    [::]:3003              [::]:0                 LISTENING       4101',
  '  TCP    [::1]:3003             [::]:0                 LISTENING       4100',
  '  TCP    [::1]:3003             [::]:0                 LISTENING       9999',
  '  TCP    [::1]:51004            [::1]:3003             ESTABLISHED     4201',
  '  UDP    0.0.0.0:5353           *:*                                    2200',
  '',
].join('\r\n');

describe('listeningPids', () => {
  test('returns each listener of the port once, on IPv4 and IPv6, without the own PID', () => {
    expect(listeningPids(NETSTAT, 3003, OWN_PID)).toEqual([4100, 4101]);
  });

  test('matches the whole port, not a part of it', () => {
    expect(listeningPids(NETSTAT, 300, OWN_PID)).toEqual([]);
    expect(listeningPids(NETSTAT, 30030, OWN_PID)).toEqual([5000]);
  });

  test('returns nothing for empty output', () => {
    expect(listeningPids('', 3003, OWN_PID)).toEqual([]);
    expect(listeningPids('\r\n', 3003, OWN_PID)).toEqual([]);
  });
});

describe('connectedPids', () => {
  test('adds the processes connected to the port, without the own PID or PID 0', () => {
    expect(connectedPids(NETSTAT, 3003, OWN_PID)).toEqual([4100, 4200, 4101, 4201]);
  });

  test('matches the whole port, not a part of it', () => {
    expect(connectedPids(NETSTAT, 300, OWN_PID)).toEqual([]);
    expect(connectedPids(NETSTAT, 30030, OWN_PID)).toEqual([5000, 4300]);
  });

  test('returns nothing for empty output', () => {
    expect(connectedPids('', 3003, OWN_PID)).toEqual([]);
  });
});

describe('lsofPids', () => {
  test('returns the PIDs lsof lists, without the own PID', () => {
    expect(lsofPids('4100\n9999\n4101\n', OWN_PID)).toEqual([4100, 4101]);
  });

  test('returns nothing for empty output', () => {
    expect(lsofPids('', OWN_PID)).toEqual([]);
  });
});
