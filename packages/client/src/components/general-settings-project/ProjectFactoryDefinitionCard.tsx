/**
 * Shows `.funny/factory.yaml` status, validation errors, and the source
 * (`member`, `repository`, `default`) of each definable factory setting, with
 * an action to drop a member's override (openspec
 * factory-definition-and-measurement, task 2.8).
 */
import {
  FACTORY_DEFINABLE_FIELDS,
  type FactoryDefinableField,
  type FactoryDefinitionStatus,
  type FactorySettingSource,
  type FactorySettingSources,
} from '@funny/shared/contracts/factory-definition';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { dropFactoryOverride } from '@/data/factory/actions';
import { toastError } from '@/lib/toast-error';

import { ProjectSettingRow } from './setting-primitives';

const FIELD_LABELS: Record<FactoryDefinableField, string> = {
  label: 'Label',
  flowName: 'Flow',
  maxConcurrent: 'Concurrency',
  autoMerge: 'Auto-merge',
  sensitivePaths: 'Sensitive paths',
  sizeGateEnabled: 'Size gate',
  maxLowRiskLines: 'Max low-risk lines',
  sizeIgnoredPaths: 'Size ignored paths',
  approvalAdjustMaxLines: 'Approval adjust max lines',
  stageLimits: 'Stage limits',
  stepOverrides: 'Step overrides',
  stageAgents: 'Stage agents',
  batch: 'Merge batch',
  dependencies: 'Dependencies',
  tooBig: 'Too-big issues',
  commitSpecPath: 'Commit spec path',
  holdPathsAwaitingApproval: 'Hold paths awaiting approval',
  overlapIgnoredPaths: 'Files that never make runs wait',
  baseBranch: 'Base branch',
  laneLabelPrefix: 'Lane label prefix',
  laneBranchPrefix: 'Lane branch prefix',
  laneFinishBranch: 'Lane finish branch',
};

const SOURCE_BADGE_VARIANT: Record<FactorySettingSource, 'default' | 'secondary' | 'outline'> = {
  member: 'default',
  repository: 'secondary',
  default: 'outline',
};

const SOURCE_LABEL_KEYS: Record<FactorySettingSource, readonly [string, string]> = {
  member: ['factory.definition.source.member', 'Member'],
  repository: ['factory.definition.source.repository', 'Repository'],
  default: ['factory.definition.source.default', 'Default'],
};

function SettingSourceRow({
  field,
  source,
  canDrop,
  dropping,
  onDrop,
}: {
  field: FactoryDefinableField;
  source: FactorySettingSource;
  canDrop: boolean;
  dropping: boolean;
  onDrop: (field: FactoryDefinableField) => void;
}) {
  const { t } = useTranslation();
  const [labelKey, fallback] = SOURCE_LABEL_KEYS[source];
  return (
    <div
      className="flex items-center justify-between gap-2 py-1 text-xs"
      data-testid={`factory-setting-source-${field}`}
    >
      <span className="text-foreground">{FIELD_LABELS[field]}</span>
      <div className="flex items-center gap-2">
        <Badge
          size="xs"
          variant={SOURCE_BADGE_VARIANT[source]}
          data-testid={`factory-source-badge-${field}`}
        >
          {t(labelKey, fallback)}
        </Badge>
        {source === 'member' && canDrop ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={dropping}
            onClick={() => onDrop(field)}
            data-testid={`factory-drop-override-${field}`}
          >
            {t('factory.definition.useRepo', 'Use repository value')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function DefinitionAlerts({ definition }: { definition: FactoryDefinitionStatus | undefined }) {
  const { t } = useTranslation();
  if (!definition) return null;
  return (
    <>
      {definition.errors.length > 0 ? (
        <Alert variant="destructive" data-testid="factory-definition-errors">
          <AlertDescription>
            <p className="font-medium">
              {t('factory.definition.invalidTitle', '.funny/factory.yaml is invalid')}
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
              {definition.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {definition.missingSecrets && definition.missingSecrets.length > 0 ? (
        <Alert data-testid="factory-definition-missing-secrets">
          <AlertDescription>
            <p className="font-medium">
              {t(
                'factory.definition.missingSecretsTitle',
                'Secrets listed in .funny/factory.yaml not found in project secrets',
              )}
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs">
              {definition.missingSecrets.map(({ stage, secret }) => (
                <li key={`${stage}:${secret}`}>
                  <span className="font-mono">{secret}</span> ({stage})
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

export function ProjectFactoryDefinitionPanel({
  definition,
  settingSources,
  canSteer,
  droppingField,
  onDropOverride,
}: {
  definition: FactoryDefinitionStatus | undefined;
  settingSources: FactorySettingSources | undefined;
  canSteer: boolean;
  droppingField: FactoryDefinableField | null;
  onDropOverride: (field: FactoryDefinableField) => void;
}) {
  const { t } = useTranslation();
  const hasAlerts =
    Boolean(definition && definition.errors.length > 0) ||
    Boolean(definition?.missingSecrets && definition.missingSecrets.length > 0);
  const interestingFields = settingSources
    ? FACTORY_DEFINABLE_FIELDS.filter(
        (field) =>
          settingSources[field] === 'member' ||
          settingSources[field] === 'repository' ||
          Boolean(definition?.present),
      )
    : [];

  if (!hasAlerts && !definition?.present && interestingFields.length === 0) {
    return null;
  }

  return (
    <ProjectSettingRow
      settingId="factory.definition"
      title={t('factory.definition.sourcesTitle', 'Setting sources (.funny/factory.yaml)')}
      description={
        definition?.present && definition.commit
          ? t('factory.definition.atCommit', 'Read from default branch at {{sha}}', {
              sha: definition.commit.slice(0, 7),
            })
          : t(
              'factory.definition.desc',
              'Shows whether each setting comes from you, the repository, or the default',
            )
      }
    >
      <div className="space-y-3" data-testid="factory-definition-panel">
        <DefinitionAlerts definition={definition} />

        {interestingFields.length > 0 && settingSources ? (
          <div className="bg-card rounded-lg border p-3" data-testid="factory-definition-sources">
            {definition?.present && definition.commit ? (
              <div className="mb-2 flex justify-end">
                <span
                  className="text-muted-foreground font-mono text-xs"
                  data-testid="factory-definition-commit"
                >
                  {definition.commit.slice(0, 7)}
                </span>
              </div>
            ) : null}
            <div className="divide-border divide-y">
              {interestingFields.map((field) => (
                <SettingSourceRow
                  key={field}
                  field={field}
                  source={settingSources[field]}
                  canDrop={canSteer}
                  dropping={droppingField === field}
                  onDrop={onDropOverride}
                />
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </ProjectSettingRow>
  );
}

export function ProjectFactoryDefinitionCard({
  projectId,
  definition,
  settingSources,
  canSteer,
  onDropped,
}: {
  projectId: string;
  definition: FactoryDefinitionStatus | undefined;
  settingSources: FactorySettingSources | undefined;
  canSteer: boolean;
  onDropped: () => void;
}) {
  const { t } = useTranslation();
  const [droppingField, setDroppingField] = useState<FactoryDefinableField | null>(null);

  const handleDrop = (field: FactoryDefinableField) => {
    setDroppingField(field);
    void dropFactoryOverride(projectId, field)
      .andTee(() => toast.success(t('factory.toast.overrideDropped', 'Using the repository value')))
      .orTee((error) => toastError(error, 'factory'))
      .match(
        () => {
          setDroppingField(null);
          onDropped();
        },
        () => setDroppingField(null),
      );
  };

  return (
    <ProjectFactoryDefinitionPanel
      definition={definition}
      settingSources={settingSources}
      canSteer={canSteer}
      droppingField={droppingField}
      onDropOverride={handleDrop}
    />
  );
}
