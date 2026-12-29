import type { WorkflowNodeRunStatus } from '@funny/shared/types/workflows';
import {
  Ban,
  Check,
  Circle,
  CircleDashed,
  Hourglass,
  MessageCircleQuestion,
  SkipForward,
  X,
  type LucideIcon,
} from 'lucide-react';

/** How a step's state looks on the canvas and in a run's step list. */
export const NODE_STATUS_LOOK: Record<
  WorkflowNodeRunStatus,
  { icon: LucideIcon; text: string; border?: string }
> = {
  pending: { icon: Circle, text: 'text-muted-foreground' },
  running: { icon: CircleDashed, text: 'text-status-info', border: 'border-status-info' },
  completed: { icon: Check, text: 'text-status-success', border: 'border-status-success' },
  skipped: { icon: SkipForward, text: 'text-muted-foreground' },
  failed: { icon: X, text: 'text-status-error', border: 'border-status-error' },
  cancelled: { icon: Ban, text: 'text-muted-foreground' },
  waiting_approval: {
    icon: MessageCircleQuestion,
    text: 'text-status-warning',
    border: 'border-status-warning',
  },
  waiting_slot: {
    icon: Hourglass,
    text: 'text-status-warning',
    border: 'border-status-warning border-dashed',
  },
};
