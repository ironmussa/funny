import { FolderPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { buildPath } from '@/lib/url';

/** The "add project" button of a view's header, beside its new-thread button. */
export function NewProjectButton({ testId }: { testId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const label = t('sidebar.addProject', 'Add project');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="muted"
          size="icon-sm"
          data-testid={testId}
          aria-label={label}
          onClick={() => navigate(buildPath('/new'))}
        >
          <FolderPlus className="icon-base" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
