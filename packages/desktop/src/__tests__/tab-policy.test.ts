import { describe, expect, test } from 'bun:test';

import {
  DEFAULT_TAB_SIZE,
  buildChromeUserAgent,
  cdpDownloadState,
  computeTabBounds,
  ephemeralPartitionForContext,
  persistentPartitionForUser,
  pickTabSession,
  resolveDownloadTargetPath,
  scaleCssBoundsForZoom,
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

  test('parks a hidden tab with one pixel inside the content area, keeping its last size', () => {
    const content = { width: 1440, height: 900 };
    const shown = computeTabBounds({ x: 100.4, y: 50.6, width: 800, height: 600 }, null, content);
    expect(shown).toEqual({ x: 100, y: 51, width: 800, height: 600 });

    // Regression: a tab parked wholly outside the window stopped compositing after a
    // navigation, and the agent's clicks never reached it (agent-browser-engine, 7.4).
    const hiddenWithLast = computeTabBounds(
      null,
      { x: 100, y: 51, width: 800, height: 600 },
      content,
    );
    expect(hiddenWithLast).toEqual({ x: 1439, y: 899, width: 800, height: 600 });

    const hiddenNeverShown = computeTabBounds(null, null, content);
    expect(hiddenNeverShown).toEqual({
      x: 1439,
      y: 899,
      width: DEFAULT_TAB_SIZE.width,
      height: DEFAULT_TAB_SIZE.height,
    });
  });

  test('scales CSS pixel bounds by webFrame zoom factor and hides empty/null rects', () => {
    expect(scaleCssBoundsForZoom({ x: 100, y: 40, width: 800, height: 600 }, 1.25)).toEqual({
      x: 125,
      y: 50,
      width: 1000,
      height: 750,
    });
    expect(scaleCssBoundsForZoom(null, 1.5)).toBeNull();
    expect(scaleCssBoundsForZoom({ x: 0, y: 0, width: 0, height: 600 }, 1)).toBeNull();
    expect(scaleCssBoundsForZoom({ x: 10, y: 20, width: 400, height: 300 }, 0)).toEqual({
      x: 10,
      y: 20,
      width: 400,
      height: 300,
    });
  });

  test('strips path traversal from suggested download filenames', () => {
    expect(resolveDownloadTargetPath('/tmp/downloads', '../../etc/passwd')).toBe(
      '/tmp/downloads/passwd',
    );
    expect(resolveDownloadTargetPath('/tmp/downloads', 'report.pdf')).toBe(
      '/tmp/downloads/report.pdf',
    );
  });

  test('regression: a popup of a disposed ephemeral context never opens in the persistent profile', () => {
    const ephemeral = new Map([['CTX_1', 'ephemeral-session']]);
    const persistent = () => 'persistent-session';
    expect(pickTabSession(undefined, ephemeral, persistent)).toBe('persistent-session');
    expect(pickTabSession('CTX_1', ephemeral, persistent)).toBe('ephemeral-session');
    expect(pickTabSession('CTX_GONE', ephemeral, persistent)).toBeUndefined();
  });

  test('an Electron download maps to the CDP progress states the runner reads', () => {
    expect(cdpDownloadState('progressing', false)).toBe('inProgress');
    expect(cdpDownloadState('interrupted', false)).toBe('inProgress');
    expect(cdpDownloadState('completed', true)).toBe('completed');
    expect(cdpDownloadState('cancelled', true)).toBe('canceled');
    expect(cdpDownloadState('interrupted', true)).toBe('canceled');
  });
});
