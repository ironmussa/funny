import { describe, expect, test } from 'bun:test';

import { planChunkNames } from '../app-chunk-groups';

interface Node {
  imports?: string[];
  lazy?: string[];
  size?: number;
}

/** A module graph from `{ id: { imports, lazy } }`, with importers derived. */
function graph(nodes: Record<string, Node>) {
  const importers = new Map<string, string[]>();
  const dynamicImporters = new Map<string, string[]>();
  for (const [id, n] of Object.entries(nodes)) {
    for (const d of n.imports ?? []) importers.set(d, [...(importers.get(d) ?? []), id]);
    for (const d of n.lazy ?? []) dynamicImporters.set(d, [...(dynamicImporters.get(d) ?? []), id]);
  }
  return {
    getModuleIds: () => Object.keys(nodes)[Symbol.iterator](),
    getModuleInfo: (id: string) =>
      nodes[id]
        ? {
            importedIds: nodes[id].imports ?? [],
            dynamicallyImportedIds: nodes[id].lazy ?? [],
            importers: importers.get(id) ?? [],
            dynamicImporters: dynamicImporters.get(id) ?? [],
            code: 'x'.repeat(nodes[id].size ?? 100),
          }
        : null,
  };
}

describe('planChunkNames', () => {
  const g = graph({
    main: { imports: ['boot-lib'], lazy: ['App', 'LoginPage'] },
    'boot-lib': {},
    App: { imports: ['store', 'button'], lazy: ['Panel', 'Dialog', 'Editor'] },
    LoginPage: { imports: ['button'] },
    store: {},
    button: { imports: ['boot-lib'] },
    Panel: { imports: ['badge', 'big-chart'] },
    Dialog: { imports: ['badge', 'needs-monaco'] },
    Editor: { imports: ['monaco', 'needs-monaco'] },
    badge: { imports: ['store'] },
    'big-chart': { size: 50_000 },
    'needs-monaco': { imports: ['monaco'] },
    monaco: { size: 2_000_000 },
  });
  const names = planChunkNames(g, 'main', 'App');

  test("App's static graph goes in app, split by the other pages that share it", () => {
    expect(names.get('store')).toBe('app');
    expect(names.get('button')).toBe('app-with-login');
    expect(names.has('boot-lib')).toBe(false);
  });

  test('small shared lazy modules whose imports are loaded join lazy-shared', () => {
    expect(names.get('badge')).toBe('lazy-shared');
  });

  test('a lazy module that would pull in more code keeps automatic chunking', () => {
    // Its import (monaco) is not loaded with App: merging it would load Monaco.
    expect(names.has('needs-monaco')).toBe(false);
    expect(names.has('monaco')).toBe(false);
    // Large, or used once, or a lazy root.
    expect(names.has('big-chart')).toBe(false);
    expect(names.has('Panel')).toBe(false);
  });

  test('a page that runs without App never loads a chunk that imports App code', () => {
    const g2 = graph({
      main: { lazy: ['App', 'MobilePage'] },
      App: { imports: ['app-only'], lazy: ['Panel', 'Other'] },
      MobilePage: { lazy: ['Panel', 'Other'] },
      'app-only': {},
      Panel: { imports: ['chip', 'chip-uses-app'] },
      Other: { imports: ['chip', 'chip-uses-app'] },
      chip: {},
      'chip-uses-app': { imports: ['app-only'] },
    });
    const n = planChunkNames(g2, 'main', 'App');
    expect(n.get('chip')).toBe('lazy-shared-app-mobile');
    // Mobile may load it, but it imports App-only code: left alone.
    expect(n.has('chip-uses-app')).toBe(false);
  });

  test('without App in the graph nothing is planned', () => {
    expect(planChunkNames(graph({ main: {} }), 'main', 'App').size).toBe(0);
  });
});
