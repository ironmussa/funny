import { describe, expect, test } from 'bun:test';

import { viewDef } from '@/lib/views/registry';
import {
  locationBelongsToView,
  planViewEntry,
  restoredLocation,
  type ViewEntry,
} from '@/lib/views/workspace-plan';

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

/** The factory's default docks, already shown: a workspace saved after a first visit. */
const SHOWN = ['lanes'] as const;

describe('planViewEntry', () => {
  describe("the factory's lanes open by default", () => {
    test('on a first visit, from the switcher or a link', () => {
      expect(planViewEntry(entry({})).openDocks).toEqual(['lanes']);
      expect(planViewEntry(entry({ fromSwitcher: false })).openDocks).toEqual(['lanes']);
    });

    test('on a workspace saved before the view had defaults, once', () => {
      const plan = planViewEntry(entry({ saved: { location: '/factory', docks: ['review'] } }));
      expect(plan.openDocks).toEqual(['review', 'lanes']);
      expect(plan.closeDocks).toEqual([]);
    });

    test('not again once shown: closing them is remembered', () => {
      const saved = { location: '/factory', docks: [], defaults: ['lanes'] as const };
      expect(planViewEntry(entry({ saved })).openDocks).toEqual([]);
      expect(planViewEntry(entry({ saved, open: ['lanes'] })).closeDocks).toEqual(['lanes']);
    });

    test('another board has none, and closes them on entry', () => {
      const plan = planViewEntry(
        entry({ to: viewDef('kanban'), location: '/kanban', open: ['lanes'] }),
      );
      expect(plan.openDocks).toEqual([]);
      expect(plan.closeDocks).toEqual(['lanes']);
    });
  });

  // Regression: choosing the kanban brought back the thread open beside it, and
  // the board only showed on a second click.
  test('leave the factory and come back: the board, with its docks and sub-tab', () => {
    const plan = planViewEntry(
      entry({
        saved: {
          location: '/projects/p/threads/t?left=factory',
          docks: ['review', 'terminal'],
          reviewSubTab: 'ci',
          defaults: SHOWN,
        },
        open: ['tests'],
      }),
    );
    expect(plan).toEqual({
      openDocks: ['review', 'terminal'],
      closeDocks: ['tests'],
      reviewSubTab: 'ci',
    });
  });

  test('a dock the next view does not accept closes on the first visit', () => {
    const plan = planViewEntry(
      entry({ to: viewDef('kanban'), location: '/kanban', open: ['review', 'tests'] }),
    );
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
    // The switcher navigated there already (restoredLocation): the entry does not move again.
    expect(plan.navigateTo).toBeUndefined();
    expect(
      restoredLocation(viewDef('threads'), { location: '/projects/p/threads/t', docks: [] }, '/'),
    ).toBe('/projects/p/threads/t');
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
        saved: {
          location: '/projects/p/threads/a?left=factory',
          docks: ['review'],
          defaults: SHOWN,
        },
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

  describe('restoredLocation keeps the project scope the view is entered with', () => {
    const saved = (location: string) => ({ location, docks: [] });
    const factory = viewDef('factory');

    test('a board saved for every project does not undo the picked project', () => {
      expect(restoredLocation(factory, saved('/factory'), '/projects/p/factory')).toBeNull();
    });

    test('a thread of another project is not restored over the picked project', () => {
      expect(
        restoredLocation(
          factory,
          saved('/projects/q/threads/t?left=factory'),
          '/projects/p/factory',
        ),
      ).toBeNull();
    });

    test('a thread of the picked project does not come back either: the board opens', () => {
      expect(
        restoredLocation(
          factory,
          saved('/projects/p/threads/t?left=factory'),
          '/projects/p/factory',
        ),
      ).toBeNull();
    });

    test('a board saved for one project does not narrow every project', () => {
      expect(restoredLocation(factory, saved('/projects/p/factory'), '/factory')).toBeNull();
    });

    test('a board saved for the same projects comes back with its query', () => {
      expect(
        restoredLocation(factory, saved('/factory?projects=p&run=r1'), '/factory?projects=p'),
      ).toBe('/factory?projects=p&run=r1');
    });

    test('the docks come back even when the location does not', () => {
      const plan = planViewEntry(
        entry({
          location: '/projects/p/factory',
          saved: { ...saved('/factory'), docks: ['review'], defaults: SHOWN },
        }),
      );
      expect(plan.openDocks).toEqual(['review']);
    });
  });
});

// Regression: leaving the inbox saved the next URL (`/analytics`, or the thread
// the user went back to) as the inbox's location, since the inbox flag was
// still set in the first render of that URL; entering the inbox again went there.
describe('locationBelongsToView', () => {
  test('a URL that names a single view belongs to no composed view', () => {
    for (const url of [
      '/analytics?projects=p1',
      // Regression: back from the search view went to it again.
      '/list?origin=user&projects=p1',
      '/projects/p1/list',
      '/projects/p1/workflows',
      '/preferences/general',
    ]) {
      expect(locationBelongsToView('inbox', url)).toBe(false);
      expect(locationBelongsToView('threads', url)).toBe(false);
    }
  });

  test("a board's route belongs only to that board", () => {
    expect(locationBelongsToView('inbox', '/inbox')).toBe(true);
    expect(locationBelongsToView('inbox', '/kanban?projects=p1')).toBe(false);
    expect(locationBelongsToView('threads', '/kanban')).toBe(false);
    expect(locationBelongsToView('grid', '/threads?projects=p1')).toBe(true);
    expect(locationBelongsToView('grid', '/grid')).toBe(true);
  });

  // Regression: a grid workspace saved at the threads start page was restored
  // on entering the grid, so `/threads` jumped to `/?projects=…`.
  test('the grid lives only at its own route', () => {
    expect(locationBelongsToView('grid', '/?projects=p1')).toBe(false);
    expect(locationBelongsToView('grid', '/projects/p1/threads/t1')).toBe(false);
  });

  test('a thread belongs to a board only when opened from it', () => {
    expect(locationBelongsToView('inbox', '/projects/p1/threads/t1')).toBe(false);
    expect(locationBelongsToView('inbox', '/projects/p1/threads/t1?left=inbox')).toBe(true);
    expect(locationBelongsToView('threads', '/projects/p1/threads/t1?left=inbox')).toBe(false);
  });

  test('a thread belongs to the view it is open in', () => {
    expect(locationBelongsToView('threads', '/projects/p1/threads/t1')).toBe(true);
    expect(locationBelongsToView('factory', '/projects/p1/threads/t1?left=factory')).toBe(true);
  });
});
