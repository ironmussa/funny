import { describe, expect, test, vi, mock } from 'bun:test';

mock.module('../../lib/logger.js', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
mock.module('../../services/ws-broker.js', () => ({ wsBroker: { emitToUser: vi.fn() } }));

import { extractRefs, RefGenerations } from '../../services/browser-automation/snapshot-refs.js';

const SNAP_1 = `- textbox "Email" [ref=e4]\n- button "Go" [ref=e5]`;
const SNAP_2 = `- heading "Done" [level=1] [ref=e2]`;

describe('RefGenerations', () => {
  test('extracts refs from an AI snapshot', () => {
    expect([...extractRefs(SNAP_1)]).toEqual(['e4', 'e5']);
  });

  test('refs are unusable before any snapshot', () => {
    expect(new RefGenerations().check('e1')).toEqual({ ok: false, reason: 'no-snapshot' });
  });

  test('refs from the latest snapshot are valid', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    expect(refs.check('e5')).toEqual({ ok: true });
  });

  test('navigation invalidates refs', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    refs.invalidate('navigation');
    expect(refs.check('e5')).toEqual({ ok: false, reason: 'navigation' });
  });

  test('refs labelled on the screenshot are valid with the snapshot they came with', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    refs.addLabelled(['e9']);
    expect(refs.check('e9')).toEqual({ ok: true });
    expect(refs.check('e5')).toEqual({ ok: true });
    refs.recordSnapshot(SNAP_2);
    expect(refs.check('e9').ok).toBe(false);
  });

  test('labelled refs do not revive a snapshot the page navigated away from', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    refs.invalidate('navigation');
    refs.addLabelled(['e5']);
    expect(refs.check('e5')).toEqual({ ok: false, reason: 'navigation' });
  });

  test('a newer snapshot invalidates refs only in the older one', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    refs.recordSnapshot(SNAP_2);
    expect(refs.check('e5')).toEqual({ ok: false, reason: 'snapshot' });
    expect(refs.check('e2')).toEqual({ ok: true });
  });

  test('control change invalidates refs', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1);
    refs.invalidate('control');
    expect(refs.check('e4')).toEqual({ ok: false, reason: 'control' });
  });
});

describe('RefGenerations: changes an action reports', () => {
  const delta = (
    baseRevision: number,
    startLine: number,
    deleteCount: number,
    lines: string[],
  ) => ({
    kind: 'delta' as const,
    revision: baseRevision + 1,
    baseRevision,
    treeChange: { startLine, deleteCount, lines },
  });

  test('a delta drops the refs of the lines that went and adds the new ones', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1, 7);
    expect(refs.applyChange(delta(7, 1, 1, ['- button "Undo" [ref=e8]']))).toEqual({
      kind: 'delta',
      removed: ['- button "Go" [ref=e5]'],
      added: ['- button "Undo" [ref=e8]'],
    });
    expect(refs.check('e4')).toEqual({ ok: true });
    expect(refs.check('e8')).toEqual({ ok: true });
    expect(refs.check('e5')).toEqual({ ok: false, reason: 'snapshot' });
    // The next one is applied to the result.
    expect(refs.applyChange(delta(8, 0, 1, []))).not.toBeNull();
    expect(refs.check('e4').ok).toBe(false);
    expect(refs.check('e8').ok).toBe(true);
  });

  test('a full answer replaces every ref, also after a navigation dropped them', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1, 1, { interactive: true });
    refs.invalidate('navigation');
    expect(refs.applyChange({ kind: 'full', revision: 2, tree: SNAP_2 })).toMatchObject({
      kind: 'full',
    });
    expect(refs.check('e2')).toEqual({ ok: true });
    expect(refs.check('e5').ok).toBe(false);
    expect(refs.scope).toEqual({ interactive: true });
  });

  test('a change against a snapshot the agent does not have is not applied', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1, 1);
    expect(refs.applyChange(delta(2, 0, 1, []))).toBeNull();
    expect(refs.check('e4')).toEqual({ ok: true });
    refs.invalidate('control');
    expect(refs.applyChange({ kind: 'unchanged', revision: 2, baseRevision: 1 })).toBeNull();
    expect(refs.check('e4')).toEqual({ ok: false, reason: 'control' });
  });

  test('refs labelled on the screenshot stay valid across a delta', () => {
    const refs = new RefGenerations();
    refs.recordSnapshot(SNAP_1, 1);
    refs.addLabelled(['e9']);
    refs.applyChange(delta(1, 1, 1, []));
    expect(refs.check('e9')).toEqual({ ok: true });
  });
});

describe('agent URL normalisation', () => {
  test('adds a scheme to bare hosts', async () => {
    const { normalizeUrl } = await import('../../services/browser-automation/browser-tools.js');
    expect(normalizeUrl('dash.cloudflare.com')).toBe('https://dash.cloudflare.com/');
    expect(normalizeUrl('localhost:5173/app')).toBe('http://localhost:5173/app');
    expect(normalizeUrl('https://example.com/x')).toBe('https://example.com/x');
    expect(normalizeUrl('about:blank')).toBe('about:blank');
  });

  test('refuses schemes that reach local resources or OS handlers', async () => {
    const { normalizeUrl } = await import('../../services/browser-automation/browser-tools.js');
    for (const url of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'chrome://settings',
      'apt:firefox',
    ]) {
      expect(() => normalizeUrl(url)).toThrow(/Only http\(s\)/);
    }
  });
});

describe('extractRefs on agent-browser snapshots', () => {
  test('finds a ref listed with other attributes', () => {
    // Regression: `[level=1, ref=e1]` was not read, so the ref looked stale.
    expect([
      ...extractRefs(
        '- heading "Published" [level=1, ref=e1]\n- button "Go" [ref=e2]\n- checkbox "A" [checked, ref=e3, disabled]',
      ),
    ]).toEqual(['e1', 'e2', 'e3']);
  });

  test('does not read a ref= that is only text', () => {
    expect([...extractRefs('- text: "see [href=e9] and ref=e4"')]).toEqual([]);
  });
});
