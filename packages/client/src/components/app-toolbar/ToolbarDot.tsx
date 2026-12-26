import { cn } from '@/lib/utils';

const TONES = {
  /** Something is picked or waits for the user. */
  signal: 'bg-primary',
  running: 'bg-status-info',
  failed: 'bg-status-error',
};

/**
 * The dot on the corner of an app toolbar's icon button (the button is
 * `relative`): it says that there is something, and the button's name says what
 * and how many. `color` paints it in a project's color instead of a tone.
 */
export function ToolbarDot({
  tone = 'signal',
  color,
  testId,
}: {
  tone?: keyof typeof TONES;
  color?: string | null;
  testId: string;
}) {
  return (
    <span
      data-testid={testId}
      data-tone={color ? undefined : tone}
      className={cn(
        'ring-background absolute right-0.5 bottom-0.5 size-2 rounded-full ring-1',
        color ? 'bg-[color:var(--project-dot)]' : TONES[tone],
      )}
      style={color ? { '--project-dot': color } : undefined}
    />
  );
}
