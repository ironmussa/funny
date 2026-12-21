/**
 * The agent each of the factory's own stages runs with (openspec
 * factory-stage-agents): triage, spec, review, comment triage, the sentinel,
 * lane sync / finish / finish analysis and the guided flow setup. Listed
 * always, without validating the flow, with the agent a launch would use now
 * (from the server), where it comes from, and the member's choice. A
 * read-only stage offers only the providers that can run read-only, and shows
 * why it would not start when its agent cannot.
 */
import {
  canRunReadOnly,
  FACTORY_OWN_STAGES,
  type FactoryAgentChoice,
  type FactoryOwnStage,
  type FactoryStageAgents,
  type FactoryStageAgentSource,
  type FactoryStageAgentView,
} from '@funny/shared/contracts/factory';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EFFORT_LEVELS, PROVIDER_MODELS, PROVIDERS } from '@/lib/providers';

import { OverrideSelect, withAgentChoice } from './ProjectFactoryStepOptions';
import { ProjectSettingRow } from './setting-primitives';

type ChoiceField = keyof FactoryAgentChoice;

/** The choices with `field` of `stage` set to `value` (or removed for `null`), as for a step. */
export const withStageAgent = (
  agents: FactoryStageAgents,
  stage: FactoryOwnStage,
  field: keyof FactoryAgentChoice,
  value: string | null,
): FactoryStageAgents => withAgentChoice(agents, stage, field, value);

/** The providers a stage may run on: only those that can run read-only for a read-only stage. */
export function stageProviders(readOnly: boolean) {
  return PROVIDERS.filter((p) => !readOnly || canRunReadOnly(p.value));
}

function stageLabel(t: TFunction, stage: FactoryOwnStage): string {
  const labels: Record<FactoryOwnStage, string> = {
    triage: t('settings.factoryStage.triage', 'Triage'),
    spec: t('settings.factoryStage.spec', 'Spec writer'),
    review: t('settings.factoryStage.review', 'Review'),
    comments: t('settings.factoryStage.comments', 'Pull request comment triage'),
    sentinel: t('settings.factoryStage.sentinel', 'Sentinel (red base branch)'),
    scorer: t('settings.factoryStage.scorer', 'Scorer (post-merge)'),
    lane_sync: t('settings.factoryStage.laneSync', 'Lane sync'),
    lane_finish: t('settings.factoryStage.laneFinish', 'Lane finish (conflicts)'),
    lane_finish_analysis: t('settings.factoryStage.laneFinishAnalysis', 'Lane finish analysis'),
    flow_setup: t('settings.factoryStage.flowSetup', 'Guided flow setup'),
  };
  return labels[stage];
}

function sourceLabel(t: TFunction, source: FactoryStageAgentSource): string {
  const labels: Record<FactoryStageAgentSource, string> = {
    factory: t('settings.factoryStageSource.factory', 'Chosen here'),
    flow: t('settings.factoryStageSource.flow', 'From the flow'),
    project: t('settings.factoryStageSource.project', 'Project default'),
    default: t('settings.factoryStageSource.default', 'Factory default'),
  };
  return labels[source];
}

function StageRow({
  stage,
  readOnly,
  view,
  choice,
  onChange,
}: {
  stage: FactoryOwnStage;
  readOnly: boolean;
  view: FactoryStageAgentView | undefined;
  choice: FactoryAgentChoice | undefined;
  onChange: (field: ChoiceField, value: string | null) => void;
}) {
  const { t } = useTranslation();
  const providers = stageProviders(readOnly);
  const provider = choice?.provider ?? view?.provider ?? 'claude';
  const models = (PROVIDER_MODELS[provider] ?? []).map((model) => ({
    value: model.value,
    label: model.fallback,
  }));
  const resolved = view
    ? [view.provider, view.model, view.effort].filter(Boolean).join(' · ')
    : t('settings.factoryStageUnsaved', 'Project default');
  const testId = `settings-factory-stage-${stage}`;
  return (
    <li className="border-border/50 border-t px-4 py-2 text-xs" data-testid={testId}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-[180px]">{stageLabel(t, stage)}</span>
        {readOnly && (
          <Badge size="xs" variant="outline" data-testid={`${testId}-read-only`}>
            {t('settings.factoryStageReadOnly', 'Read-only')}
          </Badge>
        )}
        <span className="text-muted-foreground flex-1" data-testid={`${testId}-resolved`}>
          {resolved}
          {view && ` (${sourceLabel(t, view.source)})`}
        </span>
        <OverrideSelect
          defaultLabel={t('settings.factoryStageNoChoice', 'Default')}
          label={t('settings.projectFactoryProvider', 'Provider')}
          value={choice?.provider}
          options={providers.map((p) => ({ value: p.value, label: p.label }))}
          onChange={(value) => onChange('provider', value)}
          testId={`${testId}-provider`}
        />
        <OverrideSelect
          defaultLabel={t('settings.factoryStageNoChoice', 'Default')}
          label={t('settings.projectFactoryModel', 'Model')}
          value={choice?.model}
          options={models}
          onChange={(value) => onChange('model', value)}
          testId={`${testId}-model`}
        />
        <OverrideSelect
          defaultLabel={t('settings.factoryStageNoChoice', 'Default')}
          label={t('settings.projectFactoryEffort', 'Effort')}
          value={choice?.effort}
          options={EFFORT_LEVELS.map((e) => ({ value: e.value, label: e.label }))}
          onChange={(value) => onChange('effort', value)}
          testId={`${testId}-effort`}
        />
      </div>
      {view?.problem && (
        <Alert variant="destructive" className="mt-2" data-testid={`${testId}-problem`}>
          <AlertDescription>{view.problem}</AlertDescription>
        </Alert>
      )}
    </li>
  );
}

export function ProjectFactoryStageAgents({
  agents,
  views,
  onSave,
}: {
  /** The member's choices per stage. */
  agents: FactoryStageAgents;
  /** What each stage resolves to now; absent before the first save. */
  views: FactoryStageAgentView[] | undefined;
  onSave: (stageAgents: FactoryStageAgents) => void;
}) {
  const { t } = useTranslation();
  const byStage = new Map(views?.map((view) => [view.stage, view]));
  return (
    <>
      <ProjectSettingRow
        settingId="factory.stageAgents"
        title={t('settings.projectFactoryStageAgents', 'Factory stage agents')}
        description={t(
          'settings.projectFactoryStageAgentsDesc',
          'The provider, model and effort of each stage the factory runs. Read-only stages only run on Claude or Codex',
        )}
      >
        {null}
      </ProjectSettingRow>
      <ul data-testid="settings-factory-stage-agents">
        {FACTORY_OWN_STAGES.map(({ id, readOnly }) => (
          <StageRow
            key={id}
            stage={id}
            readOnly={readOnly}
            view={byStage.get(id)}
            choice={agents[id]}
            onChange={(field, value) => onSave(withStageAgent(agents, id, field, value))}
          />
        ))}
      </ul>
    </>
  );
}
