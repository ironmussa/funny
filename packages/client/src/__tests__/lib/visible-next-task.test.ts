/** `http.client.handling_ms` is measured only while the page stays visible. */
import { describe, expect, test } from 'bun:test';

import { createVisibleNextTask } from '@/lib/api/visible-next-task';

function setup() {
  const listeners: Array<() => void> = [];
  const page = {
    visibilityState: 'visible' as DocumentVisibilityState,
    addEventListener: (_type: 'visibilitychange', listener: () => void) => {
      listeners.push(listener);
    },
  };
  const pending: Array<() => void> = [];
  const nextTask = createVisibleNextTask(page, (fn) => pending.push(fn));
  const setVisibility = (state: DocumentVisibilityState) => {
    page.visibilityState = state;
    for (const listener of listeners) listener();
  };
  const runTasks = () => pending.splice(0).forEach((fn) => fn());
  return { nextTask, setVisibility, runTasks };
}

describe('visible next task', () => {
  test('a visible page measures', () => {
    const { nextTask, runTasks } = setup();
    let ran = 0;
    nextTask(() => ran++);
    runTasks();
    expect(ran).toBe(1);
  });

  test('a hidden page does not measure', () => {
    const { nextTask, setVisibility, runTasks } = setup();
    setVisibility('hidden');
    let ran = 0;
    nextTask(() => ran++);
    runTasks();
    expect(ran).toBe(0);
  });

  test('a page hidden and shown again before the task ran does not measure', () => {
    const { nextTask, setVisibility, runTasks } = setup();
    let ran = 0;
    nextTask(() => ran++);
    setVisibility('hidden');
    setVisibility('visible');
    runTasks();
    expect(ran).toBe(0);
  });
});
