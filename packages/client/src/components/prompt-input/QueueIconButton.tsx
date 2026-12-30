import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface QueueIconButtonProps {
  testId: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'muted' | 'muted-strong';
  children: React.ReactNode;
}

/** An action of the queue or of one of its messages. */
export function QueueIconButton({
  testId,
  label,
  onClick,
  disabled,
  variant = 'muted',
  children,
}: QueueIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          data-testid={testId}
          type="button"
          variant={variant}
          size="icon-xs"
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
