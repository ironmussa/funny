import { Checkbox } from '@/components/ui/checkbox';

type TriCheckboxState = 'checked' | 'unchecked' | 'indeterminate';

interface TriCheckboxProps {
  state: TriCheckboxState;
  onToggle?: (e: React.MouseEvent<HTMLElement>) => void;
  size?: 'sm' | 'default';
  className?: string;
  'data-testid'?: string;
  'aria-label'?: string;
}

/**
 * A checkbox whose state the caller owns, with a third "some selected" state:
 * the shadcn Checkbox at the dense list sizes. The caller decides the next
 * state from the click (`onToggle` gets the event, for shift-click ranges and
 * `stopPropagation` inside clickable rows).
 */
export function TriCheckbox({
  state,
  onToggle,
  size = 'default',
  className,
  'data-testid': testId,
  'aria-label': ariaLabel,
}: TriCheckboxProps) {
  return (
    <Checkbox
      size={size === 'sm' ? 'xs' : 'sm'}
      checked={state === 'checked'}
      indeterminate={state === 'indeterminate'}
      onClick={onToggle}
      aria-label={ariaLabel}
      className={className}
      data-testid={testId}
    />
  );
}
