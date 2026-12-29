import { cn } from '@/lib/utils';

const TONES = {
  /** Something is picked, or waits for the user. */
  signal: 'bg-primary text-primary-foreground',
  running: 'bg-status-info text-white',
  failed: 'bg-status-error text-white',
};

const MAX_COUNT = 99;

/**
 * The mark on the bottom right corner of an icon button (the button is
 * `relative`): a dot that says there is something or, with `count`, how many
 * (up to "99+", centered under the icon; the button's tooltip says the exact number). It takes no room,
 * so the buttons beside it never move, and it leaves the top of the icon free:
 * the arrow tells pull from push. `color` paints it in a project's color
 * instead of a tone.
 */
export function ButtonIndicator({
  count,
  tone = 'signal',
  color,
  testId,
}: {
  count?: number;
  tone?: keyof typeof TONES;
  color?: string | null;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      data-tone={color ? undefined : tone}
      className={cn(
        'ring-background pointer-events-none absolute rounded-full ring-1',
        count === undefined
          ? 'right-0.5 bottom-0.5 size-2'
          : 'text-3xs -bottom-0.5 h-3.5 min-w-3.5 px-[3px] text-center leading-3.5 font-bold tabular-nums',
        // At the corner "99+" would hang over the next button: it is as wide as the icon's own button.
        count !== undefined && (count > MAX_COUNT ? 'inset-x-0 mx-auto w-fit' : '-right-1'),
        color ? 'bg-[color:var(--project-dot)]' : TONES[tone],
      )}
      style={color ? { '--project-dot': color } : undefined}
    >
      {count !== undefined && (count > MAX_COUNT ? `${MAX_COUNT}+` : count)}
    </span>
  );
}
