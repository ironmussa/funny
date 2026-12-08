/**
 * The app's two icon rails, laid out as in the web client: the left one
 * holds what the web's global sidebar holds (show / hide the thread list and
 * the views, threads and grid), the right one the tool docks (files). Thread
 * headers carry no layout buttons.
 */

import { IconButton } from '@funny/gpuix-ui/button';
import { Icon } from '@funny/gpuix-ui/icon';
import { memo, type ReactNode } from 'react';

import type { NativeApplicationServices } from '../application';
import type { NativeMainView } from '../thread-grid-state';
import { useNativeColors } from './hooks';

const RAIL_WIDTH = 44;

function Rail({
  testId,
  side,
  children,
}: {
  testId: string;
  side: 'left' | 'right';
  children: ReactNode;
}) {
  const colors = useNativeColors();
  return (
    <div
      testId={testId}
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        flexShrink: 0,
        width: RAIL_WIDTH,
        height: '100%',
        paddingTop: 8,
        gap: 6,
        backgroundColor: colors.background,
        borderColor: colors.border,
        ...(side === 'left' ? { borderRightWidth: 1 } : { borderLeftWidth: 1 }),
      }}
    >
      {children}
    </div>
  );
}

export const ViewRail = memo(function ViewRail({
  application,
  mainView,
  sidebarVisible,
  onToggleSidebar,
}: {
  application: NativeApplicationServices;
  mainView: NativeMainView;
  sidebarVisible: boolean;
  onToggleSidebar(): void;
}) {
  return (
    <Rail testId="view-rail" side="left">
      <IconButton
        testId="sidebar-toggle"
        label={sidebarVisible ? 'Hide sidebar (Ctrl+B)' : 'Show sidebar (Ctrl+B)'}
        icon={<Icon name="navigation" />}
        onPress={onToggleSidebar}
      />
      <IconButton
        testId="view-switch-threads"
        label="Threads"
        selected={mainView === 'thread'}
        icon={<Icon name="chat" />}
        onPress={() => application.showThread()}
      />
      <IconButton
        testId="view-switch-grid"
        label="Grid"
        selected={mainView === 'grid'}
        icon={<Icon name="grid" />}
        onPress={() => application.showGrid()}
      />
    </Rail>
  );
});

export const ToolRail = memo(function ToolRail({
  filesVisible,
  onToggleFiles,
}: {
  filesVisible: boolean;
  onToggleFiles(): void;
}) {
  return (
    <Rail testId="tool-rail" side="right">
      <IconButton
        testId="file-tree-toggle"
        label={filesVisible ? 'Hide files' : 'Show files'}
        selected={filesVisible}
        icon={<Icon name="file" />}
        onPress={onToggleFiles}
      />
    </Rail>
  );
});
