import { Check, CircleDot, CircleIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

import type { TodoItem } from './utils';

export function TodoList({ todos }: { todos: TodoItem[] }) {
  return (
    <div className="space-y-1">
      {todos.map((todo) => (
        <div key={`${todo.content}-${todo.activeForm ?? ''}`} className="flex items-start gap-2">
          {
            // oxlint-disable-next-line anti-slop-effect/prefer-effect-match -- plain literal ternary, not an Effect tagged union
            todo.status === 'completed' ? (
              <Check className="icon-base text-status-success/80 mt-1 shrink-0" />
            ) : todo.status === 'in_progress' ? (
              <CircleDot className="icon-base text-status-info mt-1 shrink-0" />
            ) : (
              <CircleIcon className="icon-base text-muted-foreground/50 mt-1 shrink-0" />
            )
          }
          <span
            className={cn(
              'text-sm leading-relaxed',
              todo.status === 'completed' && 'text-muted-foreground line-through',
              todo.status === 'in_progress' && 'text-foreground font-medium',
              todo.status === 'pending' && 'text-muted-foreground',
            )}
          >
            {todo.content}
          </span>
        </div>
      ))}
    </div>
  );
}
