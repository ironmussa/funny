import { DEFAULT_MAX_OPEN_ISSUES } from '@funny/shared/contracts/automations';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { defaultIssuesForm, type IssuesForm } from './automation-issues-form';

const MODES = ['off', 'grouped', 'separate'] as const;

/** Whether the findings of the automation's check become issues, and how many. */
export function IssueFields({
  issues,
  onChange,
}: {
  issues: IssuesForm | null;
  onChange: (issues: IssuesForm | null) => void;
}) {
  const { t } = useTranslation();
  const mode = issues?.mode ?? 'off';
  return (
    <section className="space-y-2">
      <div>
        <label htmlFor="automation-issues-mode" className="settings-label">
          {t('automationIssues.title')}
        </label>
        <Select
          value={mode}
          onValueChange={(value) => {
            const next = MODES.find((option) => option === value);
            if (!next) return;
            onChange(next === 'off' ? null : { ...(issues ?? defaultIssuesForm), mode: next });
          }}
        >
          <SelectTrigger
            id="automation-issues-mode"
            className="w-full"
            data-testid="automation-issues-mode"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MODES.map((option) => (
              <SelectItem
                key={option}
                value={option}
                data-testid={`automation-issues-mode-${option}`}
              >
                {t(`automationIssues.mode.${option}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground mt-1 text-xs">{t(`automationIssues.hint.${mode}`)}</p>
      </div>
      {issues && (
        <div className="flex gap-3">
          <div className="flex-1">
            <label htmlFor="automation-issues-label" className="settings-label">
              {t('automationIssues.label')}
            </label>
            <Input
              id="automation-issues-label"
              size="xs"
              maxLength={50}
              placeholder="maintenance"
              data-testid="automation-issues-label"
              value={issues.label}
              onChange={(e) => onChange({ ...issues, label: e.target.value })}
            />
          </div>
          <div className="flex-1">
            <label htmlFor="automation-issues-max-open" className="settings-label">
              {t('automationIssues.maxOpen')}
            </label>
            <Input
              id="automation-issues-max-open"
              type="number"
              min={1}
              max={50}
              size="xs"
              placeholder={
                issues.mode === 'grouped'
                  ? String(DEFAULT_MAX_OPEN_ISSUES)
                  : t('automationIssues.noLimit')
              }
              data-testid="automation-issues-max-open"
              value={issues.maxOpen}
              onChange={(e) => onChange({ ...issues, maxOpen: e.target.value })}
            />
          </div>
        </div>
      )}
    </section>
  );
}
