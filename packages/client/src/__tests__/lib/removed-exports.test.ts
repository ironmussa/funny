/* oxlint-disable import/namespace -- every name read here must be missing from its module */
import { describe, expect, test } from 'bun:test';

import * as layoutIds from '@/components/dockview/layout-ids';
import * as laneSync from '@/components/factory-board/lane-sync';
import * as projectHeader from '@/components/thread/ProjectHeader';
import * as listRowStyles from '@/lib/list-row-styles';

/**
 * Issue #727: names no other file used, deleted or kept to their own file.
 * Read each name as a member, never pass a namespace on or ask it with `in`:
 * fallow would then count every export of the module as used and stop
 * reporting dead ones.
 */
describe('exports removed as dead code', () => {
  test('layout-ids has no sameSet', () => {
    // @ts-expect-error -- not exported
    expect(layoutIds.sameSet).toBeUndefined();
  });

  test('list-row-styles has no destructive action style', () => {
    // @ts-expect-error -- not exported
    expect(listRowStyles.listRowDestructiveActionClassName).toBeUndefined();
  });

  test('lane-sync keeps its lane finish toasts to itself', () => {
    // @ts-expect-error -- not exported
    expect(laneSync.toastLaneFinishStarted).toBeUndefined();
    // @ts-expect-error -- not exported
    expect(laneSync.toastLaneFinishResult).toBeUndefined();
  });

  test('ProjectHeader keeps its ThreadHeaderActions to itself', () => {
    // @ts-expect-error -- not exported
    expect(projectHeader.ThreadHeaderActions).toBeUndefined();
  });
});
