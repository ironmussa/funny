/**
 * The kind of change a run is taken as and who said so (openspec
 * factory-change-kinds, D5), and the member's correction. It decides what the
 * regression proof runs; the server still checks it against the files.
 */
import {
  factoryChangeKindSchema,
  isFactoryRunEnded,
  runChangeKind,
  type FactoryChangeKind,
} from '@funny/shared/contracts/factory';
import { useTranslation } from 'react-i18next';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { setFactoryRunChangeKind } from '@/data/factory/actions';
import { useCanSteerProject } from '@/data/projects/hooks';
import type { FactoryQueueRun } from '@/lib/api/factory';
import { toastError } from '@/lib/toast-error';

export function RunChangeKind({ run }: { run: FactoryQueueRun }) {
  const { t } = useTranslation();
  const canSteer = useCanSteerProject(run.projectId);
  const { kind, by } = runChangeKind(run);
  const labels: Record<FactoryChangeKind, string> = {
    behavior: t('factoryRunDetail.changeKind.behavior', 'Behavior'),
    tests: t('factoryRunDetail.changeKind.tests', 'Tests only'),
    cleanup: t('factoryRunDetail.changeKind.cleanup', 'Cleanup'),
  };
  const proof: Record<FactoryChangeKind, string> = {
    behavior: t(
      'factoryRunDetail.changeKind.behaviorProof',
      'Its tests must fail without the change.',
    ),
    tests: t(
      'factoryRunDetail.changeKind.testsProof',
      'Its tests must pass 5 times. If it changes anything else, or the flow does not allow this kind, it is proved as behavior.',
    ),
    cleanup: t(
      'factoryRunDetail.changeKind.cleanupProof',
      'It needs no regression test. If it weakens a test or adds a lint suppression, or the flow does not allow this kind, it is proved as behavior.',
    ),
  };
  const source =
    by === 'member'
      ? t('factoryRunDetail.changeKind.byMember', 'Set by a member')
      : t('factoryRunDetail.changeKind.byTriage', 'Named by triage');
  const choose = (value: string) => {
    const next = factoryChangeKindSchema.parse(value);
    if (next === kind) return;
    void setFactoryRunChangeKind(run.projectId, run.id, next)
      .andTee(() => toast.success(t('factory.toast.changeKind', 'Kind of change set')))
      .orTee((error) => toastError(error, 'factory'));
  };
  // While it merges, its proof was already read: the server refuses a new kind.
  const editable = canSteer && !isFactoryRunEnded(run.state) && run.state !== 'merging';
  return (
    <div className="flex flex-col gap-1" data-testid="factory-run-detail-change-kind">
      <div className="flex items-center gap-2">
        <span>{t('factoryRunDetail.changeKind.title', 'Kind of change')}</span>
        {editable ? (
          <Select value={kind} onValueChange={choose}>
            <SelectTrigger
              size="xs"
              className="w-32"
              aria-label={t('factoryRunDetail.changeKind.title', 'Kind of change')}
              data-testid="factory-run-detail-change-kind-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {factoryChangeKindSchema.options.map((option) => (
                <SelectItem
                  key={option}
                  value={option}
                  data-testid={`factory-run-detail-change-kind-${option}`}
                >
                  {labels[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <span className="text-foreground">{labels[kind]}</span>
        )}
        {by && <span data-testid="factory-run-detail-change-kind-source">{source}</span>}
      </div>
      <p>{proof[kind]}</p>
    </div>
  );
}
