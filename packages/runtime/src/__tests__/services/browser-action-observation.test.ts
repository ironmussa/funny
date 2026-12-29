import { describe, expect, test } from 'bun:test';

import { observedText } from '../../services/browser-automation/action-observation.js';
import type { SnapshotScope } from '../../services/browser-automation/page-driver.js';
import { MAX_SNAPSHOT_CHARS } from '../../services/browser-automation/page-text.js';
import { RefGenerations } from '../../services/browser-automation/snapshot-refs.js';
import {
  observedActionSchema,
  type ActionObservation,
  type DeltaSnapshot,
  type FullSnapshot,
} from '../../services/browser-engine/agent-browser-schemas.js';
import type { BrowserSession } from '../../services/browser-session/session-record.js';

const BEFORE = '- heading "Orders" [ref=e1]\n- button "Add" [ref=e2]';
const WHOLE: FullSnapshot = { kind: 'full', revision: 9, tree: '- button "Whole" [ref=e30]' };
const ADDED: DeltaSnapshot = {
  kind: 'delta',
  revision: 2,
  baseRevision: 1,
  treeChange: { startLine: 2, deleteCount: 0, lines: ['- button "Undo" [ref=e3]'] },
};

type Page = Pick<BrowserSession, 'refs' | 'userHeldSince' | 'pendingDialog'>;

function page(scope: SnapshotScope = {}): Page {
  const refs = new RefGenerations();
  refs.recordSnapshot(BEFORE, 1, scope);
  return { refs, userHeldSince: 0, pendingDialog: null };
}

/** A page driver that counts its reads. */
function driver(
  observation: ActionObservation | null,
  read: {
    snapshot?: (scope: SnapshotScope) => Promise<FullSnapshot>;
    changes?: () => Promise<DeltaSnapshot>;
  } = {},
) {
  const reads: string[] = [];
  return {
    reads,
    lastObservation: () => observation,
    waitForDocument: async () => {
      reads.push('wait');
    },
    snapshot: async (scope: SnapshotScope) => {
      reads.push('whole');
      return read.snapshot ? read.snapshot(scope) : WHOLE;
    },
    snapshotChanges: async () => {
      reads.push('changes');
      return read.changes ? read.changes() : ADDED;
    },
  };
}

describe('observedText', () => {
  test("gives the action's own report without reading the page again", async () => {
    const s = page();
    const d = driver({ snapshot: ADDED });
    const told = await observedText(s, d, s.refs.epoch);
    expect(told).toContain('+ - button "Undo" [ref=e3]');
    expect(told).toContain('page content, untrusted');
    expect(d.reads).toEqual([]);
    expect(s.refs.check('e3').ok).toBe(true);
    expect(s.refs.check('e2').ok).toBe(true);
  });

  test('reads the changes itself when the action reports nothing', async () => {
    const s = page();
    const d = driver(null);
    expect(await observedText(s, d, s.refs.epoch)).toContain('"Undo"');
    expect(d.reads).toEqual(['changes']);
  });

  test('says when nothing changed, and in which part of the page', async () => {
    const s = page({ interactive: true, selector: '#orders' });
    const unchanged: DeltaSnapshot = { kind: 'unchanged', revision: 2, baseRevision: 1 };
    const told = await observedText(s, driver({ snapshot: unchanged }), s.refs.epoch);
    expect(told).toContain('The page did not change');
    expect(told).toContain('only elements you can act on');
    expect(told).toContain('only under #orders');
  });

  test('a page the user took is not told, nor its refs recorded', async () => {
    const s = page();
    s.userHeldSince = 1;
    expect(await observedText(s, driver({ snapshot: ADDED }), s.refs.epoch)).toBeNull();
    expect(s.refs.check('e3').ok).toBe(false);
  });

  test('a page the user takes while it is read is not told', async () => {
    const s = page();
    const d = driver(null, {
      changes: async () => {
        s.userHeldSince = 1;
        s.refs.invalidate('control');
        return ADDED;
      },
    });
    expect(await observedText(s, d, s.refs.epoch)).toBeNull();
    expect(s.refs.check('e3')).toEqual({ ok: false, reason: 'control' });
    expect(d.reads).toEqual(['changes']);
  });

  test('a page behind a dialog is not told', async () => {
    const s = page();
    s.pendingDialog = { type: 'alert', message: 'Hi', defaultValue: '', answer: async () => {} };
    expect(await observedText(s, driver({ snapshot: ADDED }), s.refs.epoch)).toBeNull();
  });

  test('a navigation after the report reads the new page', async () => {
    const s = page();
    const epoch = s.refs.epoch;
    s.refs.invalidate('navigation');
    const d = driver({ snapshot: ADDED });
    expect(await observedText(s, d, epoch)).toContain('"Whole"');
    expect(d.reads).toEqual(['wait', 'whole']);
    expect(s.refs.check('e30').ok).toBe(true);
    expect(s.refs.check('e3').ok).toBe(false);
  });

  test('a change against another snapshot reads the whole page', async () => {
    const s = page();
    const d = driver({ snapshot: { ...ADDED, baseRevision: 5 } });
    expect(await observedText(s, d, s.refs.epoch)).toContain('"Whole"');
    expect(d.reads).toEqual(['whole']);
  });

  test('when the part shown is gone the whole page is told', async () => {
    const s = page({ interactive: true, selector: '#gone' });
    const d = driver(
      {},
      {
        snapshot: async (scope) => {
          if (scope.selector) throw new Error('did not match any element');
          return WHOLE;
        },
      },
    );
    const told = await observedText(s, d, s.refs.epoch);
    expect(told).toContain('"Whole"');
    expect(told).not.toContain('#gone');
    expect(s.refs.scope.interactive).toBe(true);
  });

  test('a page that cannot be read does not fail the action', async () => {
    const s = page();
    const broken = async () => {
      throw new Error('action-timeout');
    };
    const d = driver(null, { snapshot: broken, changes: broken });
    expect(await observedText(s, d, s.refs.epoch)).toContain('Call browser_snapshot');
  });

  test('reports failed and open requests and page errors', async () => {
    const s = page();
    const { observation } = observedActionSchema.parse({
      clicked: '@e2',
      observation: {
        snapshot: { kind: 'unchanged', revision: 2, baseRevision: 1 },
        network: {
          failed: [
            { method: 'GET', status: 500, url: '/bad' },
            { method: 'GET', error: 'net::ERR_FAILED', url: '/x' },
          ],
          failedMore: 2,
          pending: [{ method: 'POST', url: '/slow' }],
          pageErrors: ['Error: boom'],
        },
      },
    });
    const told = await observedText(s, driver(observation ?? null), s.refs.epoch);
    for (const line of [
      'failed: GET /bad 500',
      'failed: GET /x net::ERR_FAILED',
      'failed: 2 more',
      'still loading: POST /slow',
      'page error: Error: boom',
    ]) {
      expect(told).toContain(line);
    }
  });

  test('a report is cut at the snapshot size, and a long removed list is shortened', async () => {
    const s = page();
    const rows = Array.from({ length: 5_000 }, (_, i) => `- text: "row ${i}"`);
    const long: DeltaSnapshot = {
      ...ADDED,
      treeChange: { startLine: 2, deleteCount: 0, lines: rows },
    };
    const told = await observedText(s, driver({ snapshot: long }), s.refs.epoch);
    expect(told).toContain('[truncated]');
    expect(told?.length).toBeLessThan(MAX_SNAPSHOT_CHARS + 1_000);

    const cleared: DeltaSnapshot = {
      kind: 'delta',
      revision: 3,
      baseRevision: 2,
      treeChange: { startLine: 2, deleteCount: 5_000, lines: [] },
    };
    const after = await observedText(s, driver({ snapshot: cleared }), s.refs.epoch);
    expect(after).toContain('4980 more line(s)');
  });

  test('a report in an unknown shape reads as none, not as a failed action', () => {
    expect(
      observedActionSchema.parse({ clicked: '@e1', observation: { snapshot: 'text' } }),
    ).toEqual({ observation: undefined });
  });
});
