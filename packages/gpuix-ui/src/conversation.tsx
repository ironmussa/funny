import { referenceDark } from '@funny/ui-contracts/tokens';
import type { EventPayload, StyleDesc } from '@gpuix/react';
import type { JSX } from '@gpuix/react/jsx-runtime';
import type { ReactElement, ReactNode } from 'react';

import { useGpuixUiTheme } from './theme';

type DivProps = JSX.IntrinsicElements['div'];
export interface ConversationProps extends Omit<DivProps, 'style'> {
  compact?: boolean;
  style?: StyleDesc;
}

export function ConversationViewport({
  compact = false,
  style,
  ...props
}: ConversationProps): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <div
      {...props}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        minHeight: 0,
        width: '100%',
        padding: compact ? theme.spacing.small : theme.spacing.large,
        backgroundColor: theme.colors.background,
        ...style,
      }}
    />
  );
}

/**
 * One row of the conversation, centered in a column of at most
 * `conversationMaximumWidth`. A `<virtual-list>` lays its rows out at its left
 * edge and ignores `alignSelf`, so the row is a full-width band that centers
 * its content column itself.
 */
export function ConversationRow({
  compact = false,
  style,
  children,
  ...props
}: ConversationProps): ReactElement {
  return (
    <div
      {...props}
      style={{
        display: 'flex',
        flexDirection: 'row',
        justifyContent: 'center',
        width: '100%',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          maxWidth: referenceDark.layout.conversationMaximumWidth,
          paddingTop: compact ? 5 : 8,
          paddingBottom: compact ? 5 : 8,
          ...style,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export interface UserMessageCardProps extends ConversationProps {
  onActivate?: () => void;
}
export function UserMessageCard({
  onActivate,
  style,
  tabIndex,
  ...props
}: UserMessageCardProps): ReactElement {
  const theme = useGpuixUiTheme();
  const activateOnKey = (event: EventPayload) => {
    if (event.key?.toLowerCase() === 'enter' || event.key === ' ') onActivate?.();
  };
  return (
    <div
      role={onActivate ? 'button' : 'article'}
      {...props}
      tabIndex={onActivate ? (tabIndex ?? 0) : tabIndex}
      onClick={onActivate}
      onKeyDown={onActivate ? activateOnKey : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: theme.spacing.xsmall,
        width: '100%',
        paddingTop: theme.spacing.small,
        paddingBottom: theme.spacing.small,
        paddingLeft: theme.spacing.medium,
        paddingRight: theme.spacing.medium,
        color: referenceDark.colors.inverseText,
        backgroundColor: referenceDark.colors.inverseSurface,
        borderWidth: onActivate ? 1 : 0,
        borderColor: referenceDark.colors.inverseSurface,
        borderRadius: theme.radii.large,
        cursor: onActivate ? 'pointer' : 'default',
        boxShadow: { offsetX: 0, offsetY: 4, blurRadius: 6, spreadRadius: -1, color: '#00000040' },
        ...style,
      }}
    />
  );
}

export function AssistantMessage({
  source,
  rich = true,
  style,
  fallback,
}: {
  source: string;
  rich?: boolean;
  style?: StyleDesc;
  fallback?: ReactNode;
}): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: theme.spacing.small,
        width: '100%',
        color: theme.colors.text,
        ...style,
      }}
    >
      {rich ? <markdown source={source} /> : (fallback ?? <text>{source}</text>)}
    </div>
  );
}
