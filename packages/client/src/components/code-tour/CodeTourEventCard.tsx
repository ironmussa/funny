import type { CodeTourUpdatedEventData } from '@funny/shared/contracts/code-tour';
import { AlertTriangle, BookOpenCheck, FileCode2, ListChecks } from 'lucide-react';

import {
  EventCard,
  EventCardBar,
  EventCardBody,
  EventCardEnd,
  EventCardIcon,
  EventCardTitle,
} from '@/components/thread/EventCard';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useViewSwitch } from '@/hooks/use-view-switch';
import { useUIStore } from '@/stores/ui-store';

interface CodeTourEventCardProps {
  data: CodeTourUpdatedEventData;
  threadId?: string;
}

export function CodeTourEventCard({ data, threadId }: CodeTourEventCardProps) {
  const { open } = useViewSwitch();

  return (
    <EventCard padding="none" data-testid="code-tour-event-card">
      <EventCardBar>
        <EventCardIcon icon={BookOpenCheck} />
        <EventCardTitle className="min-w-0 truncate">{data.title}</EventCardTitle>
        <Badge variant="outline" size="xs">
          v{data.version}
        </Badge>
        <EventCardEnd>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            onClick={() => {
              if (threadId) useUIStore.getState().setSelectedCodeTourThreadId(threadId);
              open('code-tours');
            }}
            data-testid="code-tour-event-open"
          >
            Open Code Tour
          </Button>
        </EventCardEnd>
      </EventCardBar>
      <EventCardBody className="text-muted-foreground flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1">
          <ListChecks className="icon-xs" />
          {data.stepCount} {data.stepCount === 1 ? 'step' : 'steps'}
        </span>
        <span className="inline-flex items-center gap-1">
          <FileCode2 className="icon-xs" />
          {data.fileCount} {data.fileCount === 1 ? 'file' : 'files'}
        </span>
        {data.riskCount > 0 && (
          <span className="text-status-warning inline-flex items-center gap-1">
            <AlertTriangle className="icon-xs" />
            {data.riskCount} {data.riskCount === 1 ? 'risk' : 'risks'}
          </span>
        )}
      </EventCardBody>
    </EventCard>
  );
}
