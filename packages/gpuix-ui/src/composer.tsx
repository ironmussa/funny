import { referenceDark } from '@funny/ui-contracts/tokens';
import type { StyleDesc } from '@gpuix/react';
import type { JSX } from '@gpuix/react/jsx-runtime';
import type { ReactElement, ReactNode } from 'react';

import { Icon } from './icon';
import { Select, SelectContent, SelectItem, SelectTrigger } from './select';
import { useGpuixUiTheme } from './theme';

type DivProps = JSX.IntrinsicElements['div'];
export interface ComposerProps extends Omit<DivProps, 'style'> {
  lifecycle?: 'idle' | 'pending' | 'running' | 'waiting' | 'read-only' | 'error';
  style?: StyleDesc;
}
export function PromptComposer({
  lifecycle = 'idle',
  style,
  ...props
}: ComposerProps): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <div
      {...props}
      testId={props.testId ?? `prompt-composer-${lifecycle}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        maxWidth: referenceDark.layout.composerMaximumWidth,
        alignSelf: 'center',
        // The web's `bg-input/80` and `border-border/80`.
        backgroundColor: `${referenceDark.colors.input}cc`,
        borderWidth: 1,
        borderColor: lifecycle === 'error' ? theme.colors.danger : `${theme.colors.border}cc`,
        borderRadius: theme.radii.medium,
        ...style,
      }}
    />
  );
}
export function PromptEditorSurface({ style, ...props }: ComposerProps): ReactElement {
  return (
    <div
      {...props}
      style={{
        display: 'flex',
        flexDirection: 'column',
        paddingTop: 8,
        paddingLeft: 12,
        paddingRight: 12,
        ...style,
      }}
    />
  );
}
export function ComposerContext({ style, ...props }: ComposerProps): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <div
      {...props}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        color: theme.colors.muted,
        fontSize: theme.fontSizes.caption,
        ...style,
      }}
    />
  );
}
export function ComposerActions({ style, ...props }: ComposerProps): ReactElement {
  return (
    <div
      {...props}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        minHeight: 36,
        paddingTop: 10,
        paddingBottom: 10,
        paddingLeft: 8,
        paddingRight: 8,
        gap: 4,
        ...style,
      }}
    />
  );
}

/**
 * A setting of the composer's toolbar (model, mode) as a select, drawn like the
 * web's selector triggers: 12px text in a 28px borderless pill, a faint chevron,
 * and an optional muted `prefix` (the provider before the model).
 */
export function ComposerSelect({
  value,
  items,
  onValueChange,
  disabled = false,
  prefix,
  testId,
}: {
  value: string;
  items: Array<{ value: string; label: string }>;
  onValueChange(value: string): void;
  disabled?: boolean;
  prefix?: string;
  testId?: string;
}): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <Select value={value} items={items} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger
        testId={testId}
        style={{
          justifyContent: 'flex-start',
          gap: 4,
          minHeight: 28,
          height: 28,
          paddingLeft: 8,
          paddingRight: 8,
          borderWidth: 0,
          backgroundColor: 'transparent',
          fontSize: 12,
          flexShrink: 1,
          minWidth: 0,
          hover: { backgroundColor: theme.colors.raised },
        }}
      >
        {prefix ? (
          <>
            <text style={{ color: theme.colors.muted, fontSize: 12 }}>{prefix}</text>
            <text style={{ color: theme.colors.muted, fontSize: 12 }}>·</text>
          </>
        ) : null}
        {/* The label, not the raw value ("Opus 5.5", not "opus-5.5"). */}
        <text style={{ color: theme.colors.text, fontSize: 12, lineClamp: 1, flexShrink: 1 }}>
          {items.find((item) => item.value === value)?.label ?? value}
        </text>
        <Icon name="chevron-down" size={12} color={theme.colors.muted} style={{ opacity: 0.6 }} />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <text style={{ fontSize: 12 }}>{item.label}</text>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * One of the toolbar's settings (model, mode), drawn like the web's selector
 * triggers: small text in a 28px pill. `muted` parts read as context
 * (the provider before the model).
 */
export function ComposerChip({
  parts,
  testId,
}: {
  parts: ReadonlyArray<{ text: string; muted?: boolean }>;
  testId?: string;
}): ReactElement {
  const theme = useGpuixUiTheme();
  return (
    <div
      testId={testId}
      style={{
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        height: 28,
        paddingLeft: 8,
        paddingRight: 8,
        borderRadius: theme.radii.medium,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {parts.map((part, index) => (
        <text
          // oxlint-disable-next-line react/no-array-index-key -- the parts are a fixed, ordered label
          key={index}
          style={{
            color: part.muted ? theme.colors.muted : theme.colors.text,
            fontSize: 12,
            lineClamp: 1,
            flexShrink: index === parts.length - 1 ? 1 : 0,
          }}
        >
          {part.text}
        </text>
      ))}
    </div>
  );
}

/**
 * The composer's 28px square action: the web's send button (foreground fill,
 * dark arrow) or its stop button (destructive fill).
 */
export function ComposerActionButton({
  icon,
  label,
  onPress,
  disabled = false,
  tone = 'send',
  testId,
}: {
  icon: ReactNode;
  label: string;
  onPress(): void;
  disabled?: boolean;
  tone?: 'send' | 'stop';
  testId?: string;
}): ReactElement {
  const theme = useGpuixUiTheme();
  const fill = tone === 'stop' ? theme.colors.danger : theme.colors.text;
  return (
    <div
      testId={testId}
      role="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? -1 : 0}
      onClick={disabled ? undefined : onPress}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 28,
        height: 28,
        flexShrink: 0,
        borderRadius: theme.radii.medium,
        backgroundColor: fill,
        opacity: disabled ? 0.5 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        hover: disabled ? undefined : { opacity: 0.9 },
      }}
    >
      {icon}
    </div>
  );
}
