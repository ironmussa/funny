import { Button, type ButtonProps } from '@/components/ui/button';

export interface FilterButtonProps extends Omit<
  ButtonProps,
  'variant' | 'size' | 'gap' | 'weight'
> {
  /** The filter narrows the list. */
  active?: boolean;
  /** How an active filter looks: `warning` for one that shows what is usually hidden (archived). */
  tone?: 'default' | 'warning';
}

/**
 * The button of a toolbar filter or sort, usually a menu's trigger. Every list
 * uses this one, so the filters have the same height everywhere, the `xs` step
 * of the control scale, like the search field beside them.
 */
export function FilterButton({ active = false, tone = 'default', ...props }: FilterButtonProps) {
  const activeVariant = tone === 'warning' ? 'filter-warning' : 'filter-active';
  return (
    <Button
      type="button"
      variant={active ? activeVariant : 'filter'}
      size="xs"
      gap="tight"
      weight="normal"
      {...props}
    />
  );
}
