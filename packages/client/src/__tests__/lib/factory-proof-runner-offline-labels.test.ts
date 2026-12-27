/**
 * How a run parked because its runner was offline for the regression proof
 * reads (#821): the runner's absence and the retry, never a fault of the change.
 */
import { describe, expect, test } from 'bun:test';

import { decodeFactoryRunReason } from '@funny/shared/contracts/factory-run-vocabulary';
import i18next from 'i18next';

import { factoryRunReasonDetail, factoryRunReasonText } from '@/lib/factory-run-labels';
import en from '@/locales/en/translation.json';
import es from '@/locales/es/translation.json';
import pt from '@/locales/pt/translation.json';

const reason = decodeFactoryRunReason('runner offline for the regression proof')!;

describe('a run whose runner was offline for its proof', () => {
  test.each([
    ['en', en, 'the runner was offline', 'Nothing is wrong with the change', 'Retry the run'],
    ['es', es, 'el runner estaba desconectado', 'no tiene ningún problema', 'Reintenta'],
    ['pt', pt, 'o runner estava offline', 'Não há nada de errado', 'Tente a execução de novo'],
  ])('says so in %s, and that a retry is enough', (lng, translation, label, fine, retry) => {
    const i18n = i18next.createInstance();
    void i18n.init({ lng, resources: { [lng]: { translation } }, initAsync: false });
    const t = i18n.t.bind(i18n);
    expect(factoryRunReasonText(t, reason)).toContain(label);
    const detail = factoryRunReasonDetail(t, { reason, risk: null });
    expect(detail).toContain(fine);
    expect(detail).toContain(retry);
  });
});
