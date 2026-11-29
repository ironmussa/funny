import { describe, expect, test } from 'bun:test';

import { viewDef } from '@/lib/views/registry';
import { planViewEntry, type ViewEntry } from '@/lib/views/workspace-plan';

const entry = (patch: Partial<ViewEntry>): ViewEntry => ({
  from: viewDef('threads'),
  to: viewDef('factory'),
  saved: undefined,
  fromSwitcher: true,
  atHome: true,
  location: '/factory',
  open: [],
  ...patch,
});

describe('planViewEntry', () => {
  test('leave the factory and come back: same thread, docks and sub-tab', () => {
    const plan = planViewEntry(
      entry({
        saved: {
          location: '/projects/p/threads/t?left=factory',
          docks: ['review', 'terminal'],
          reviewSubTab: 'ci',
        },
        open: ['tests'],
      }),
    );
    expect(plan).toEqual({
      navigateTo: '/projects/p/threads/t?left=factory',
      openDocks: ['review', 'terminal'],
      closeDocks: ['tests'],
      reviewSubTab: 'ci',
    });
  });

  test('a dock the next view does not accept closes on the first visit', () => {
    const plan = planViewEntry(entry({ open: ['review', 'tests'] }));
    expect(plan).toEqual({ openDocks: [], closeDocks: ['tests'] });
  });

  test('the tests come back in the threads view', () => {
    const plan = planViewEntry(
      entry({
        from: viewDef('factory'),
        to: viewDef('threads'),
        saved: { location: '/projects/p/threads/t', docks: ['tests'] },
        location: '/',
        open: [],
      }),
    );
    expect(plan.openDocks).toEqual(['tests']);
    expect(plan.navigateTo).toBe('/projects/p/threads/t');
  });

  test('each view keeps its own docks', () => {
    const plan = planViewEntry(
      entry({
        from: viewDef('factory'),
        to: viewDef('threads'),
        saved: { location: '/', docks: [] },
        location: '/',
        open: ['review'],
      }),
    );
    expect(plan).toEqual({ openDocks: [], closeDocks: ['review'] });
  });

  test('a link wins over the saved state', () => {
    const plan = planViewEntry(
      entry({
        fromSwitcher: false,
        atHome: false,
        saved: { location: '/projects/p/threads/a?left=factory', docks: ['review'] },
        location: '/projects/p/threads/b?left=factory&panel=files',
        open: ['files', 'tests'],
      }),
    );
    expect(plan).toEqual({ openDocks: [], closeDocks: ['tests'] });
  });

  test('back from a single view restores the docks, and the location only at home', () => {
    const saved = { location: '/projects/p/threads/t', docks: ['review', 'terminal'] as const };
    const home = planViewEntry(
      entry({
        from: viewDef('analytics'),
        to: viewDef('threads'),
        fromSwitcher: false,
        atHome: true,
        saved,
        location: '/',
        open: ['review'],
      }),
    );
    expect(home.navigateTo).toBe('/projects/p/threads/t');
    expect(home.openDocks).toEqual(['terminal']);

    const link = planViewEntry(
      entry({
        from: viewDef('analytics'),
        to: viewDef('threads'),
        fromSwitcher: false,
        atHome: false,
        saved,
        location: '/projects/p/threads/other',
        open: [],
      }),
    );
    expect(link.navigateTo).toBeUndefined();
    expect(link.openDocks).toEqual(['review', 'terminal']);
  });

  test('a single view changes nothing', () => {
    expect(planViewEntry(entry({ to: viewDef('analytics'), open: ['review'] }))).toEqual({
      openDocks: [],
      closeDocks: [],
    });
  });

  describe('keeps the project scope the view was entered with', () => {
    const saved = (location: string) => ({ location, docks: ['review' as const] });

    test('a board saved for every project does not undo the picked project', () => {
      const plan = planViewEntry(
        entry({ location: '/projects/p/factory', saved: saved('/factory') }),
      );
      expect(plan.navigateTo).toBeUndefined();
      expect(plan.openDocks).toEqual(['review']);
    });

    test('a thread of another project is not restored over the picked project', () => {
      const plan = planViewEntry(
        entry({
          location: '/projects/p/factory',
          saved: saved('/projects/q/threads/t?left=factory'),
        }),
      );
      expect(plan.navigateTo).toBeUndefined();
    });

    test('a thread of the picked project comes back', () => {
      const plan = planViewEntry(
        entry({
          location: '/projects/p/factory',
          saved: saved('/projects/p/threads/t?left=factory'),
        }),
      );
      expect(plan.navigateTo).toBe('/projects/p/threads/t?left=factory');
    });

    test('a board saved for one project does not narrow every project', () => {
      const plan = planViewEntry(
        entry({ location: '/factory', saved: saved('/projects/p/factory') }),
      );
      expect(plan.navigateTo).toBeUndefined();
    });
  });
});
