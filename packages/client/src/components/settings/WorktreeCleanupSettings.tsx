import { Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingRow, SettingsSection } from '@/components/settings/SettingRow';
import type { SettingId } from '@/components/settings/settings-index';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoadingState } from '@/components/ui/loading-state';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { WithTooltip } from '@/components/ui/tooltip';
import { runCleanupNow, saveCleanupPolicy } from '@/data/storage-cleanup/actions';
import { useStorageCleanup } from '@/data/storage-cleanup/hooks';
import type {
  CleanupReport,
  KeepLocalChangesMode,
  WorktreeCleanupPolicy,
  WorktreeCleanupRules,
} from '@/lib/api/storage-cleanup';

const KEEP_MODES: KeepLocalChangesMode[] = ['uncommitted', 'any-local-files', 'edited-tracked'];

/**
 * A day count that can be turned off (`null`). Saved when the field loses focus.
 * Callers key it by the saved value, so a confirmed change starts a fresh draft.
 */
function DaysField({
  value,
  min,
  onChange,
  testId,
}: {
  value: number | null;
  min: number;
  onChange: (value: number | null) => void;
  testId: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value === null ? '' : String(value));

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    if (Number.isNaN(parsed) || parsed < min) {
      setDraft(value === null ? '' : String(value));
      return;
    }
    if (parsed !== value) onChange(parsed);
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        type="number"
        min={min}
        className="h-8 w-20"
        value={draft}
        disabled={value === null}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
        aria-label={t('cleanup.days')}
        data-testid={`${testId}-days`}
      />
      <Switch
        checked={value !== null}
        onCheckedChange={(checked) => onChange(checked ? Math.max(min, 7) : null)}
        data-testid={`${testId}-toggle`}
      />
    </div>
  );
}

type RuleName = 'inactive' | 'settled' | 'merged' | 'noCommits' | 'keepChanges';

interface RuleRow {
  title: string;
  description: string;
  control: ReactNode;
}

/**
 * The rules a cleanup applies, row by row: the user's own (Settings →
 * Worktrees → Cleanup, `UserCleanupRules`) or a project's custom ones
 * (`ProjectCleanupRules`). Both render the same controls; only the user's rows
 * are in the settings index.
 */
function useRuleRows(
  rules: WorktreeCleanupRules,
  onChange: (update: Partial<WorktreeCleanupRules>) => void,
  testIdPrefix: string,
): Record<RuleName, RuleRow> {
  const { t } = useTranslation();
  return {
    inactive: {
      title: t('cleanup.inactive'),
      description: t('cleanup.inactiveDesc'),
      control: (
        <DaysField
          key={String(rules.inactiveDays)}
          value={rules.inactiveDays}
          min={1}
          onChange={(inactiveDays) => onChange({ inactiveDays })}
          testId={`${testIdPrefix}-inactive`}
        />
      ),
    },
    settled: {
      title: t('cleanup.settled'),
      description: t('cleanup.settledDesc'),
      control: (
        <DaysField
          key={String(rules.settledDays)}
          value={rules.settledDays}
          min={0}
          onChange={(settledDays) => onChange({ settledDays })}
          testId={`${testIdPrefix}-settled`}
        />
      ),
    },
    merged: {
      title: t('cleanup.merged'),
      description: t('cleanup.mergedDesc'),
      control: (
        <Switch
          checked={rules.mergedPrs}
          onCheckedChange={(mergedPrs) => onChange({ mergedPrs })}
          data-testid={`${testIdPrefix}-merged-toggle`}
        />
      ),
    },
    noCommits: {
      title: t('cleanup.noCommits'),
      description: t('cleanup.noCommitsDesc'),
      control: (
        <Switch
          checked={rules.settledWithoutCommits}
          onCheckedChange={(settledWithoutCommits) => onChange({ settledWithoutCommits })}
          data-testid={`${testIdPrefix}-no-commits-toggle`}
        />
      ),
    },
    keepChanges: {
      title: t('cleanup.keepChanges'),
      description: t(`cleanup.keep.${rules.keepLocalChanges}Desc`),
      control: (
        <Select
          value={rules.keepLocalChanges}
          onValueChange={(value) => {
            const mode = KEEP_MODES.find((known) => known === value);
            if (mode) onChange({ keepLocalChanges: mode });
          }}
        >
          <SelectTrigger className="h-8 w-48" data-testid={`${testIdPrefix}-keep-changes`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KEEP_MODES.map((mode) => (
              <SelectItem
                key={mode}
                value={mode}
                data-testid={`${testIdPrefix}-keep-changes-${mode}`}
              >
                {t(`cleanup.keep.${mode}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
    },
  };
}

function Row({ row, settingId }: { row: RuleRow; settingId: SettingId | null }) {
  return (
    <SettingRow settingId={settingId} title={row.title} description={row.description}>
      {row.control}
    </SettingRow>
  );
}

function UserCleanupRules({
  policy,
  onChange,
}: {
  policy: WorktreeCleanupPolicy;
  onChange: (update: Partial<WorktreeCleanupRules>) => void;
}) {
  const rows = useRuleRows(policy, onChange, 'cleanup');
  return (
    <>
      <Row row={rows.inactive} settingId="worktrees.cleanup-inactive" />
      <Row row={rows.settled} settingId="worktrees.cleanup-settled" />
      <Row row={rows.merged} settingId="worktrees.cleanup-merged" />
      <Row row={rows.noCommits} settingId="worktrees.cleanup-no-commits" />
      <Row row={rows.keepChanges} settingId="worktrees.cleanup-keep-changes" />
    </>
  );
}

/** A project's custom rules; found through the project's own indexed row. */
export function ProjectCleanupRules({
  rules,
  onChange,
}: {
  rules: WorktreeCleanupRules;
  onChange: (update: Partial<WorktreeCleanupRules>) => void;
}) {
  const rows = useRuleRows(rules, onChange, 'project-cleanup');
  return (
    <>
      {Object.entries(rows).map(([name, row]) => (
        <Row key={name} row={row} settingId={null} />
      ))}
    </>
  );
}

function CleanupReportView({ report }: { report: CleanupReport }) {
  const { t } = useTranslation();
  const finished = new Date(report.finishedAt).toLocaleString();
  return (
    <div className="border-border space-y-3 rounded-md border p-3" data-testid="cleanup-report">
      <p className="text-muted-foreground text-xs">
        {t('cleanup.lastRun', { when: finished, trigger: t(`cleanup.trigger.${report.trigger}`) })}
      </p>
      <ReportList
        title={t('cleanup.removed', { count: report.removed.length })}
        testId="cleanup-report-removed"
        items={report.removed.map((item) => ({
          id: item.path,
          path: item.path,
          detail: item.triggers.map((trigger) => t(`cleanup.reason.${trigger}`)).join(', '),
        }))}
      />
      <ReportList
        title={t('cleanup.kept', { count: report.kept.length })}
        testId="cleanup-report-kept"
        items={report.kept.map((item) => ({
          id: item.path,
          path: item.path,
          detail: [t(`cleanup.keptReason.${item.reason}`), item.detail].filter(Boolean).join(': '),
        }))}
      />
      <ReportList
        title={t('cleanup.orphaned', { count: report.orphaned.length })}
        description={t('cleanup.orphanedDesc')}
        testId="cleanup-report-orphaned"
        items={report.orphaned.map((item) => ({ id: item.path, path: item.path }))}
      />
      {report.errors.length > 0 && (
        <ReportList
          title={t('cleanup.errors', { count: report.errors.length })}
          testId="cleanup-report-errors"
          items={report.errors.map((item) => ({
            id: `${item.projectId ?? 'scratch'}:${item.message}`,
            path: item.message,
          }))}
        />
      )}
    </div>
  );
}

function ReportList({
  title,
  description,
  items,
  testId,
}: {
  title: string;
  description?: string;
  items: Array<{ id: string; path: string; detail?: string }>;
  testId: string;
}) {
  return (
    <div data-testid={testId}>
      <p className="text-xs font-medium">{title}</p>
      {description && <p className="text-muted-foreground text-xs">{description}</p>}
      {items.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {items.map((item) => (
            <li key={item.id} className="flex min-w-0 items-baseline gap-2 text-xs">
              <WithTooltip label={item.path} variant="mono">
                <span className="truncate font-mono">{item.path}</span>
              </WithTooltip>
              {item.detail && <span className="text-muted-foreground shrink-0">{item.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Preferences › Worktrees › Cleanup (openspec `storage-cleanup`). Off by
 * default; when on it runs on startup, when the policy changes, and hourly.
 * "Delete now" runs the rules at once, whatever the switch, and shows what was
 * removed, kept and orphaned.
 */
export function WorktreeCleanupSettings() {
  const { t } = useTranslation();
  const state = useStorageCleanup();
  const [running, setRunning] = useState(false);
  if (!state) return <LoadingState />;
  const { policy, lastReport } = state;

  const save = async (update: Partial<WorktreeCleanupPolicy>) => {
    const result = await saveCleanupPolicy({ ...policy, ...update });
    if (result.isOk()) toast.success(t('settings.saved'), { id: 'settings-saved' });
    else toast.error(t('cleanup.saveFailed'));
  };

  const runNow = async () => {
    setRunning(true);
    const result = await runCleanupNow();
    setRunning(false);
    if (result.isErr()) {
      toast.error(t('cleanup.runFailed', { error: result.error.message }));
      return;
    }
    toast.success(t('cleanup.runDone', { count: result.value.removed.length }));
  };

  return (
    <>
      <SettingsSection settingId="worktrees.cleanup">{t('cleanup.title')}</SettingsSection>
      <SettingRow
        settingId="worktrees.cleanup-enabled"
        title={t('cleanup.enabled')}
        description={t('cleanup.enabledDesc')}
      >
        <Switch
          checked={policy.enabled}
          onCheckedChange={(enabled) => void save({ enabled })}
          data-testid="cleanup-enabled-toggle"
        />
      </SettingRow>
      <UserCleanupRules policy={policy} onChange={(update) => void save(update)} />
      <SettingRow
        settingId="worktrees.cleanup-delete-with-threads"
        title={t('cleanup.deleteWithThreads')}
        description={t('cleanup.deleteWithThreadsDesc')}
      >
        <Switch
          checked={policy.deleteWithThreads}
          onCheckedChange={(deleteWithThreads) => void save({ deleteWithThreads })}
          data-testid="cleanup-delete-with-threads-toggle"
        />
      </SettingRow>
      <SettingRow
        settingId="worktrees.cleanup-on-archive"
        title={t('cleanup.removeOnArchive')}
        description={t('cleanup.removeOnArchiveDesc')}
      >
        <Switch
          checked={policy.removeOnArchive}
          onCheckedChange={(removeOnArchive) => void save({ removeOnArchive })}
          data-testid="cleanup-remove-on-archive-toggle"
        />
      </SettingRow>
      <SettingRow
        settingId="worktrees.cleanup-on-done"
        title={t('cleanup.removeOnDone')}
        description={t('cleanup.removeOnDoneDesc')}
      >
        <Switch
          checked={policy.removeOnDone}
          onCheckedChange={(removeOnDone) => void save({ removeOnDone })}
          data-testid="cleanup-remove-on-done-toggle"
        />
      </SettingRow>
      <SettingRow
        settingId="worktrees.cleanup-scratch"
        title={t('cleanup.scratch')}
        description={t('cleanup.scratchDesc')}
      >
        <Switch
          checked={policy.includeScratch}
          onCheckedChange={(includeScratch) => void save({ includeScratch })}
          data-testid="cleanup-scratch-toggle"
        />
      </SettingRow>
      <SettingRow
        settingId="worktrees.cleanup-run-now"
        title={t('cleanup.runNow')}
        description={t('cleanup.runNowDesc')}
      >
        <Button
          variant="destructive"
          size="sm"
          disabled={running}
          onClick={() => void runNow()}
          data-testid="cleanup-run-now"
        >
          {running ? <Spinner className="size-3.5" /> : <Trash2 className="size-3.5" />}
          {t('cleanup.runNowButton')}
        </Button>
      </SettingRow>
      {lastReport ? (
        <CleanupReportView report={lastReport} />
      ) : (
        <div className="text-muted-foreground text-xs">
          <Badge size="xs" variant="secondary">
            {t('cleanup.neverRun')}
          </Badge>
        </div>
      )}
    </>
  );
}
