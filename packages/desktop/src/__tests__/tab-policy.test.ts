import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_TAB_SIZE,
  buildChromeUserAgent,
  computeTabBounds,
  ephemeralPartitionForContext,
  persistentPartitionForUser,
  resolveDownloadTargetPath,
} from '../embedded-browser/tab-policy.js';

describe('embedded browser tab policy', () => {
  test('builds a regular Chrome user agent without Electron or funny tokens', () => {
    const linuxUa = buildChromeUserAgent('156.0.8078.129', 'linux');
    expect(linuxUa).toContain('Chrome/156.0.0.0');
    expect(linuxUa).not.toContain('Electron');
    expect(linuxUa.toLowerCase()).not.toContain('funny');

    const macUa = buildChromeUserAgent('156.0.8078.129', 'darwin');
    expect(macUa).toContain('Macintosh');
    expect(macUa).toContain('Chrome/156.0.0.0');

    const winUa = buildChromeUserAgent('156.0.8078.129', 'win32');
    expect(winUa).toContain('Windows NT 10.0');
    expect(winUa).toContain('Chrome/156.0.0.0');
  });

  test('separates persistent per-user partitions from ephemeral in-memory partitions', () => {
    const persistent = persistentPartitionForUser('user-123');
    expect(persistent).toStartWith('persist:');
    expect(persistent).toContain('user-123');

    const ephemeral = ephemeralPartitionForContext('CTX1');
    expect(ephemeral).not.toStartWith('persist:');
    expect(ephemeral).toContain('CTX1');
  });

  test('places hidden tabs offscreen at negative x while preserving last size', () => {
    const shown = computeTabBounds({ x: 100.4, y: 50.6, width: 800, height: 600 }, null);
    expect(shown).toEqual({ x: 100, y: 51, width: 800, height: 600 });

    const hiddenWithLast = computeTabBounds(null, { x: 100, y: 51, width: 800, height: 600 });
    expect(hiddenWithLast.x).toBeLessThan(-800);
    expect(hiddenWithLast.width).toBe(800);
    expect(hiddenWithLast.height).toBe(600);

    const hiddenNeverShown = computeTabBounds(null, null);
    expect(hiddenNeverShown.x).toBeLessThan(-DEFAULT_TAB_SIZE.width);
    expect(hiddenNeverShown.width).toBe(DEFAULT_TAB_SIZE.width);
    expect(hiddenNeverShown.height).toBe(DEFAULT_TAB_SIZE.height);
  });

  test('strips path traversal from suggested download filenames', () => {
    expect(resolveDownloadTargetPath('/tmp/downloads', '../../etc/passwd')).toBe(
      '/tmp/downloads/passwd',
    );
    expect(resolveDownloadTargetPath('/tmp/downloads', 'report.pdf')).toBe(
      '/tmp/downloads/report.pdf',
    );
  });
});
