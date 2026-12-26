import type { FactorySpec } from '@funny/shared/contracts/factory';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { specApprovalSections } from '@/lib/factory-answers';

import { AnswerSections } from './FactoryAnswerCard';

/** A spec's sections in the card where a member approves it, all of its text as written. */
export function SpecApprovalSections({
  spec,
  renderBody,
}: {
  spec: FactorySpec;
  renderBody: (body: string) => ReactNode;
}) {
  const { t } = useTranslation();
  return <AnswerSections sections={specApprovalSections(t, spec)} renderBody={renderBody} />;
}
