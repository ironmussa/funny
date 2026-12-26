import { FlaskConical } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { tryCheck, type EndedTrial } from '@/data/automations/check-trial';

import { checkOf, defaultCheckForm, type CheckForm } from './automation-check-form';

/** One trial at a time; changing the check, or closing the form, forgets it. */
function useCheckTrial() {
  const [trial, setTrial] = useState<EndedTrial | 'running' | null>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  const forget = () => {
    current.current?.abort();
    setTrial(null);
  };
  const run = async (projectId: string, form: CheckForm) => {
    const check = checkOf(form);
    if (!check) return;
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setTrial('running');
    const ended = await tryCheck(projectId, check, controller.signal);
    if (ended) setTrial(ended);
  };
  return { trial, run, forget };
}

function TrialResult({ trial }: { trial: EndedTrial }) {
  const { t } = useTranslation();
  if (trial.state === 'failed') {
    return (
      <p
        className="text-status-error text-xs break-words whitespace-pre-wrap"
        data-testid="automation-check-failed"
      >
        {trial.reason}
      </p>
    );
  }
  const hidden = trial.count - trial.findings.length;
  return (
    <div className="space-y-1 text-xs" data-testid="automation-check-result">
      <p>{t('automationCheck.found', { count: trial.count })}</p>
      {trial.findings.length > 0 && (
        <pre className="bg-muted max-h-40 overflow-auto rounded p-2 font-mono">
          {trial.findings.join('\n')}
        </pre>
      )}
      {hidden > 0 && (
        <p className="text-muted-foreground">{t('automationCheck.more', { count: hidden })}</p>
      )}
    </div>
  );
}

function CheckEditor({
  check,
  projectId,
  onChange,
}: {
  check: CheckForm;
  projectId: string | null;
  onChange: (check: CheckForm) => void;
}) {
  const { t } = useTranslation();
  const { trial, run, forget } = useCheckTrial();
  const change = (fields: Partial<CheckForm>) => {
    forget();
    onChange({ ...check, ...fields });
  };
  const running = trial === 'running';
  return (
    <div className="space-y-2">
      <div>
        <label htmlFor="automation-check-command" className="settings-label">
          {t('automationCheck.command')}
        </label>
        <Textarea
          id="automation-check-command"
          mono
          className="min-h-24 resize-y"
          placeholder="bun scripts/my-check.ts"
          data-testid="automation-check-command"
          value={check.command}
          onChange={(e) => change({ command: e.target.value })}
        />
        <p className="text-muted-foreground mt-1 text-xs">{t('automationCheck.commandHint')}</p>
      </div>
      <div className="flex gap-3">
        <div className="flex-1">
          <label htmlFor="automation-check-exit-codes" className="settings-label">
            {t('automationCheck.exitCodes')}
          </label>
          <Input
            id="automation-check-exit-codes"
            mono
            data-testid="automation-check-exit-codes"
            value={check.exitCodes}
            onChange={(e) => change({ exitCodes: e.target.value })}
          />
          <p className="text-muted-foreground mt-1 text-xs">{t('automationCheck.exitCodesHint')}</p>
        </div>
        <div className="flex-1">
          <label htmlFor="automation-check-timeout" className="settings-label">
            {t('automationCheck.timeout')}
          </label>
          <Input
            id="automation-check-timeout"
            type="number"
            min={1}
            max={60}
            data-testid="automation-check-timeout"
            value={check.timeoutMinutes}
            onChange={(e) => change({ timeoutMinutes: e.target.value })}
          />
        </div>
      </div>
      <Button
        variant="outline"
        size="xs"
        gap="snug"
        data-testid="automation-check-try"
        aria-busy={running}
        disabled={running || !projectId || !checkOf(check)}
        onClick={() => projectId && void run(projectId, check)}
      >
        {running ? <Spinner size="sm" /> : <FlaskConical className="icon-xs" />}
        {t(running ? 'automationCheck.trying' : 'automationCheck.try')}
      </Button>
      {trial && trial !== 'running' && <TrialResult trial={trial} />}
    </div>
  );
}

/** When the agent starts: every time, or only for the new findings of a script (the check). */
export function CheckFields({
  check,
  projectId,
  onChange,
}: {
  check: CheckForm | null;
  /** The project the check is tried in. */
  projectId: string | null;
  onChange: (check: CheckForm | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="space-y-2">
      <fieldset>
        <legend className="settings-label">{t('automationCheck.start')}</legend>
        <ToggleGroup
          size="sm"
          segmented
          className="w-fit"
          value={[check ? 'script' : 'always']}
          onValueChange={([start]) => {
            // Clicking the pressed item would clear it; one stays selected.
            if (start === 'always') onChange(null);
            else if (start === 'script') onChange(check ?? defaultCheckForm);
          }}
        >
          <ToggleGroupItem value="always" data-testid="automation-check-disabled">
            {t('automationCheck.always')}
          </ToggleGroupItem>
          <ToggleGroupItem value="script" data-testid="automation-check-enabled">
            {t('automationCheck.onFindings')}
          </ToggleGroupItem>
        </ToggleGroup>
        <p className="text-muted-foreground mt-1 text-xs">
          {t(`automationCheck.${check ? 'onFindingsHint' : 'alwaysHint'}`)}
        </p>
      </fieldset>
      {/* Another project's trial says nothing of this one: start over with it. */}
      {check && (
        <CheckEditor key={projectId} check={check} projectId={projectId} onChange={onChange} />
      )}
    </section>
  );
}
