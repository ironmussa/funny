/**
 * The grid of threads: several threads side by side, one per column, each with
 * its own header, conversation and composer (the web client's `/grid`). A
 * column that is clicked becomes the selected thread; the sidebar opens the
 * thread it picks in a column.
 */

import { IconButton } from '@funny/gpuix-ui/button';
import { Icon } from '@funny/gpuix-ui/icon';
import { StatusPin } from '@funny/gpuix-ui/sidebar';
import { scrollbarStyle } from '@funny/gpuix-ui/theme';
import { ThreadHeader } from '@funny/gpuix-ui/thread-header';
import { memo, useCallback, useEffect } from 'react';

import type { NativeApplicationServices } from '../application';
import { sidebarThreadStatus } from '../sidebar-model';
import type { NativeThreadGridState } from '../thread-grid-state';
import { selectProjectName, selectThreadRecord, selectThreadRun } from '../thread-render-selectors';
import { threadDisplayTitle } from '../thread-title';
import { selectSelectedThreadId, useNativeColors, useStoreValue } from './hooks';
import { ThreadControls } from './thread-controls';
import { SelectedThreadContent } from './thread-view';

/** A column never gets narrower than this; past it the grid scrolls sideways. */
export const NATIVE_GRID_COLUMN_MIN_WIDTH = 420;

const selectGridColumns = (state: NativeThreadGridState) => state.columns;

const GridColumnHeader = memo(function GridColumnHeader({
  application,
  selected,
  threadId,
}: {
  application: NativeApplicationServices;
  selected: boolean;
  threadId: string;
}) {
  const colors = useNativeColors();
  const thread = useStoreValue(
    application.navigationState,
    useCallback((navigation) => selectThreadRecord(navigation, threadId), [threadId]),
  );
  const projectName = useStoreValue(
    application.navigationState,
    useCallback(
      (navigation) => selectProjectName(navigation, thread?.projectId),
      [thread?.projectId],
    ),
  );
  const run = useStoreValue(
    application.workspaceState,
    useCallback((workspace) => selectThreadRun(workspace, threadId), [threadId]),
  );
  const status = run?.status ?? thread?.status ?? 'idle';
  const place = thread?.projectId ? (projectName ?? 'Project') : 'Scratch';
  return (
    <ThreadHeader
      testId={`grid-column-header-${threadId}`}
      title={threadDisplayTitle(thread?.title, 'Untitled thread')}
      metadata={thread?.branch ? `${place} · ${thread.branch}` : place}
      style={{ backgroundColor: selected ? colors.panel : colors.background }}
      leading={<StatusPin status={sidebarThreadStatus(status)} />}
      actions={
        <IconButton
          testId={`grid-remove-${threadId}`}
          label="Remove from grid"
          icon={<Icon name="close" size={14} color={colors.muted} />}
          onPress={() => application.grid.removeColumn(threadId)}
          style={{ width: 26, height: 26 }}
        />
      }
    />
  );
});

const GridColumn = memo(function GridColumn({
  application,
  last,
  selected,
  threadId,
}: {
  application: NativeApplicationServices;
  last: boolean;
  selected: boolean;
  threadId: string;
}) {
  const colors = useNativeColors();
  useEffect(() => {
    void application.data.ensureThreadLoaded(threadId);
  }, [application, threadId]);
  const focus = useCallback(() => {
    if (application.workspaceState.getState().selectedThreadId === threadId) return;
    void application.data.focusThread(threadId);
  }, [application, threadId]);
  return (
    <div
      testId={`grid-column-${threadId}`}
      aria-selected={selected || undefined}
      onMouseDown={focus}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        flexShrink: 0,
        flexBasis: 0,
        minWidth: NATIVE_GRID_COLUMN_MIN_WIDTH,
        height: '100%',
        minHeight: 0,
        borderRightWidth: last ? 0 : 1,
        borderColor: colors.border,
      }}
    >
      <GridColumnHeader application={application} selected={selected} threadId={threadId} />
      <SelectedThreadContent
        application={application}
        richContent
        scrollbarTestId={`grid-scrollbar-${threadId}`}
        threadId={threadId}
      />
      <ThreadControls threadId={threadId} application={application} />
    </div>
  );
});

function EmptyGrid() {
  const colors = useNativeColors();
  return (
    <div
      testId="grid-empty"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
      }}
    >
      <Icon name="grid" size={28} color={colors.muted} />
      <text style={{ color: colors.text }}>No threads in the grid</text>
      <text style={{ color: colors.muted }}>
        Pick a thread in the sidebar to open it in a column.
      </text>
    </div>
  );
}

export const GridView = memo(function GridView({
  application,
}: {
  application: NativeApplicationServices;
}) {
  const colors = useNativeColors();
  const columns = useStoreValue(application.grid.state, selectGridColumns);
  const selectedThreadId = useStoreValue(application.workspaceState, selectSelectedThreadId);
  return (
    <div
      testId="grid-view"
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        minWidth: 0,
        height: '100%',
      }}
    >
      <ThreadHeader
        title="Grid"
        metadata={columns.length === 1 ? '1 thread' : `${columns.length} threads`}
      />
      {columns.length === 0 ? (
        <EmptyGrid />
      ) : (
        <div
          testId="grid-container"
          style={{
            display: 'flex',
            flexDirection: 'row',
            flexGrow: 1,
            minHeight: 0,
            width: '100%',
            overflowX: 'scroll',
            overflowY: 'hidden',
            ...scrollbarStyle(colors),
          }}
        >
          {/* The row fills the dock; past the columns' minimum width it overflows and scrolls. */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'row',
              flexGrow: 1,
              minWidth: '100%',
              height: '100%',
            }}
          >
            {columns.map((threadId, index) => (
              <GridColumn
                key={threadId}
                application={application}
                last={index === columns.length - 1}
                selected={threadId === selectedThreadId}
                threadId={threadId}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
