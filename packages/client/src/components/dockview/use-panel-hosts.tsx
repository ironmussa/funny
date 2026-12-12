import type { IDockviewPanelHeaderProps, IDockviewPanelProps } from 'dockview-react';
import { type FunctionComponent, useCallback, useEffect, useMemo, useState } from 'react';

import { TOOL_TAB_COMPONENT, WorkbenchToolTab } from '@/components/workbench/WorkbenchToolTab';

import { PanelHost } from './PanelHost';

type HostCallbacks = {
  onMount: (id: string, el: HTMLElement | null) => void;
  onVisible: (id: string, visible: boolean) => void;
};

/**
 * Host of a panel whose renderer many panels share. Reports whether the panel
 * is the one shown in its group: once the user splits the right pane, each
 * group shows its own active tab, so "the active tab" is no longer one value.
 */
function DynamicPanelHost({
  panel,
  onMount,
  onVisible,
}: { panel: IDockviewPanelProps<{ hostId?: string }> } & HostCallbacks) {
  const hostId = panel.params?.hostId ?? panel.api.id;
  const { api } = panel;
  useEffect(() => {
    onVisible(hostId, api.isVisible);
    const sub = api.onDidVisibilityChange((e) => onVisible(hostId, e.isVisible));
    return () => sub.dispose();
  }, [api, hostId, onVisible]);
  return <PanelHost id={hostId} onMount={onMount} />;
}

/**
 * DOM hosts for dockview panels plus the component maps that create them.
 * `staticIds` get one renderer each (host id = component id); `dynamicIds`
 * are renderers shared by many panels, whose host id comes from the panel's
 * `hostId` param. Pass module-level arrays so the maps stay stable.
 * `visible` says, per dynamic host id, whether its panel is shown in its group.
 */
export function usePanelHosts(staticIds: readonly string[], dynamicIds: readonly string[]) {
  const [hosts, setHosts] = useState<Record<string, HTMLElement | null>>({});
  const [visible, setVisible] = useState<Record<string, boolean>>({});

  const setHostRef = useCallback((id: string, el: HTMLElement | null) => {
    setHosts((prev) => (prev[id] === el ? prev : { ...prev, [id]: el }));
  }, []);

  const setHostVisible = useCallback((id: string, isVisible: boolean) => {
    setVisible((prev) => (prev[id] === isVisible ? prev : { ...prev, [id]: isVisible }));
  }, []);

  // ── Component & tab renderers ──
  const components = useMemo(() => {
    const make = (id: string) => () => <PanelHost id={id} onMount={setHostRef} />;
    const dynamicRenderer = (props: IDockviewPanelProps<{ hostId?: string }>) => (
      <DynamicPanelHost panel={props} onMount={setHostRef} onVisible={setHostVisible} />
    );
    const map: Record<string, FunctionComponent<IDockviewPanelProps>> = {};
    for (const id of staticIds) map[id] = make(id);
    for (const id of dynamicIds) map[id] = dynamicRenderer;
    return map;
  }, [dynamicIds, setHostRef, setHostVisible, staticIds]);

  // Workbench tool tabs render their icon + title; other panels use dockview's default tab.
  const tabComponents = useMemo<Record<string, FunctionComponent<IDockviewPanelHeaderProps>>>(
    () => ({ [TOOL_TAB_COMPONENT]: WorkbenchToolTab }),
    [],
  );

  return { hosts, visible, components, tabComponents };
}
