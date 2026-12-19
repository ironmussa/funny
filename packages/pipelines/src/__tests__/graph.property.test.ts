import { describe, expect, test } from 'bun:test';

import * as fc from 'fast-check';

import type { PipelineDefinition, PipelineNode } from '../engine.js';
import { buildGraph } from '../graph.js';

const noopRun = async (ctx: Record<string, never>) => ctx;

function makeNode(name: string, dependsOn: string[]): PipelineNode<Record<string, never>> {
  return {
    name,
    dependsOn,
    run: noopRun,
  };
}

/**
 * Generates an arbitrary DAG with N nodes where node i may only depend on
 * nodes j < i, guaranteeing acyclicity while covering disconnected graphs,
 * diamonds, fan-in, fan-out, and chains.
 */
const dagSpecArb = fc
  .integer({ min: 1, max: 14 })
  .chain((count) =>
    fc.tuple(
      fc.constant(count),
      fc.tuple(
        ...Array.from({ length: count }, (_, i) =>
          i === 0
            ? fc.constant<number[]>([])
            : fc.uniqueArray(fc.integer({ min: 0, max: i - 1 }), { maxLength: i }),
        ),
      ),
    ),
  );

describe('pipeline graph properties', () => {
  test('any generated DAG builds cleanly with consistent deps/dependents invariants', () => {
    fc.assert(
      fc.property(dagSpecArb, ([count, edgeLists]) => {
        const nodes = edgeLists.map((deps, i) =>
          makeNode(
            `n${i}`,
            deps.map((d) => `n${d}`),
          ),
        );
        const pipeline: PipelineDefinition<Record<string, never>> = {
          name: 'pbt-dag',
          nodes,
        };

        const graph = buildGraph(pipeline);
        expect(graph.nodes).toHaveLength(count);
        expect(graph.regions).toHaveLength(0);

        for (const [i, node] of graph.nodes.entries()) {
          expect(node.index).toBe(i);
          expect(node.state).toBe('pending');
          for (const dep of node.deps) {
            expect(dep.dependents).toContain(node);
            expect(dep.index).toBeLessThan(node.index);
          }
          for (const dependent of node.dependents) {
            expect(dependent.deps).toContain(node);
          }
        }
      }),
    );
  });

  test('adding a back-edge (cycle) to any DAG is always rejected', () => {
    const cyclicGraphArb = dagSpecArb
      .filter(([count]) => count >= 2)
      .chain(([count, edgeLists]) =>
        fc
          .integer({ min: 0, max: count - 2 })
          .chain((from) =>
            fc
              .integer({ min: from + 1, max: count - 1 })
              .map((to) => ({ count, edgeLists, from, to })),
          ),
      );

    fc.assert(
      fc.property(cyclicGraphArb, ({ count, edgeLists, from, to }) => {
        // Build a forward path from `from` -> ... -> `to`, plus a back-edge `from` depends on `to`.
        const edges = edgeLists.map((deps) => [...deps]);
        for (let k = from + 1; k <= to; k++) {
          if (!edges[k].includes(k - 1)) edges[k].push(k - 1);
        }
        edges[from].push(to);

        const pipeline: PipelineDefinition<Record<string, never>> = {
          name: 'pbt-cycle',
          nodes: Array.from({ length: count }, (_, i) =>
            makeNode(
              `n${i}`,
              edges[i].map((d) => `n${d}`),
            ),
          ),
        };

        expect(() => buildGraph(pipeline)).toThrow(/Cycle detected/);
      }),
    );
  });

  test('referencing an unknown dependency name is always rejected', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.string({ minLength: 1, maxLength: 16 }).filter((s) => !/^n\d+$/.test(s)),
        (count, unknownDep) => {
          const nodes = Array.from({ length: count }, (_, i) =>
            makeNode(`n${i}`, i === count - 1 ? [unknownDep] : []),
          );
          expect(() => buildGraph({ name: 'pbt-unknown', nodes })).toThrow();
        },
      ),
    );
  });
});
