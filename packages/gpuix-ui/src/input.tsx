import type { EventPayload, StyleDesc } from '@gpuix/react';
import type { JSX } from '@gpuix/react/jsx-runtime';
import type { ReactElement } from 'react';

import { useGpuixUiTheme } from './theme';

type NativeInputProps = JSX.IntrinsicElements['input'];
type NativeTextareaProps = JSX.IntrinsicElements['textarea'];

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function eventValue(event: EventPayload): string {
  return isString(event.value) ? event.value : '';
}

export interface InputProps extends Omit<NativeInputProps, 'onChange' | 'style'> {
  onChange?: NativeInputProps['onChange'];
  onValueChange?: (value: string) => void;
  style?: StyleDesc;
}

export interface TextareaProps extends Omit<NativeTextareaProps, 'onChange' | 'style'> {
  onChange?: NativeTextareaProps['onChange'];
  onValueChange?: (value: string) => void;
  style?: StyleDesc;
}

function inputStyle(theme: ReturnType<typeof useGpuixUiTheme>, style?: StyleDesc): StyleDesc {
  return {
    width: '100%',
    minHeight: 36,
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 10,
    paddingRight: 10,
    backgroundColor: theme.colors.background,
    color: theme.colors.text,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radii.medium,
    // The web's `::selection`: the info blue at 45%. `accent` is a near-background gray.
    selectionColor: `${theme.colors.borderStrong}73`,
    ...style,
  };
}

/** Shared native props for `<input>` and `<textarea>`: theme, a11y name and value callbacks. */
function useEditorProps({
  onChange,
  onValueChange,
  style,
  tabIndex = 0,
  theme: nativeTheme,
  ...props
}: InputProps | TextareaProps) {
  const theme = useGpuixUiTheme();
  return {
    role: 'textbox',
    'aria-label': props.placeholder,
    ...props,
    tabIndex,
    style: inputStyle(theme, style),
    // The caret is the text color, as in a browser: `accent` is a near-background gray.
    theme: { caret: theme.colors.text, ...nativeTheme },
    onChange: (event: EventPayload) => {
      onChange?.(event);
      onValueChange?.(eventValue(event));
    },
  };
}

export function Input(props: InputProps): ReactElement {
  return <input {...useEditorProps(props)} />;
}

export function Textarea(props: TextareaProps): ReactElement {
  return <textarea {...useEditorProps(props)} />;
}
