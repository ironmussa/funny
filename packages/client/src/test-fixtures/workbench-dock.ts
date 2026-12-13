import type { WorkbenchDock } from '@/components/workbench/workbench-controller';

/**
 * An in-memory workbench dock for tests (openspec `unified-tool-workbench`):
 * an ordered list of panels, the last added or focused one active, and the
 * change events Dockview would send.
 */
export function memoryWorkbenchDock() {
  let panels: string[] = [];
  let active: string | null = null;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const dock: WorkbenchDock = {
    panels: () => panels.map((id) => ({ id, active: id === active })),
    add: ({ id, replace }) => {
      const at = replace ? panels.indexOf(replace) : -1;
      if (at >= 0) panels.splice(at, 1, id);
      else panels.push(id);
      active = id;
      emit();
    },
    addLauncher: (id) => {
      panels.push(id);
      active = id;
      emit();
    },
    focus: (id) => {
      active = id;
      emit();
    },
    close: (id) => {
      panels = panels.filter((panel) => panel !== id);
      if (active === id) active = panels.at(-1) ?? null;
      emit();
    },
    setShown: () => {},
    onDidChange: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { dock, ids: () => [...panels] };
}
