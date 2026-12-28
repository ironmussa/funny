import { cn } from '@/lib/utils';

import type { CallField } from './call-details';
import { ToolValue } from './ToolValue';

/**
 * Inputs of a call in an open card, as the generic card shows them: the
 * field's name over its value in a box. Nothing when there are none.
 */
export function CallFields({ fields, className }: { fields: CallField[]; className?: string }) {
  if (fields.length === 0) return null;
  return (
    <div className={cn('space-y-2 px-3', className)} data-testid="call-fields">
      {fields.map(({ name, value }) => (
        <div key={name} data-testid={`call-field-${name}`}>
          <div className="text-muted-foreground mb-1 text-xs font-semibold uppercase">{name}</div>
          <div className="border-border/40 bg-background/80 overflow-x-auto rounded border px-2.5 py-1.5">
            <ToolValue value={value} language={null} />
          </div>
        </div>
      ))}
    </div>
  );
}
