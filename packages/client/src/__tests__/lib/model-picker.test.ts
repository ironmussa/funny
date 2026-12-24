import { describe, expect, test, vi } from 'bun:test';

import { modelPicker, type ModelPickerInput } from '@/lib/model-picker';

const antigravity = (...models: Array<[id: string, label: string]>) => ({
  provider: 'antigravity',
  providerLabel: 'Antigravity',
  models: models.map(([id, label]) => ({ value: `antigravity:${id}`, label })),
});

const NEON = antigravity(
  ['gemini-4-neon-high', 'Gemini Neon (High)'],
  ['gemini-4-neon-xhigh', 'Gemini Neon (XHigh)'],
  ['gemini-4-neon-low', 'Gemini Neon (Low)'],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
);

function picker(input: Partial<ModelPickerInput> = {}) {
  const onChange = vi.fn();
  const onEffortChange = vi.fn();
  return {
    onChange,
    onEffortChange,
    ...modelPicker({
      value: 'claude:sonnet',
      groups: [NEON],
      onChange,
      onEffortChange,
      ...input,
    }),
  };
}

describe('modelPicker', () => {
  test('folds the models of one family into one, with its efforts in order', () => {
    const [group] = picker().groups;
    expect(group!.models.map((m) => [m.label, m.efforts.map((e) => e.value)])).toEqual([
      ['Gemini Neon', ['low', 'high', 'xhigh']],
      // What is in parentheses is not an effort: they stay as they are.
      ['Orchestrator (Neon)', []],
      ['Orchestrator (Carbon)', []],
    ]);
  });

  test('picking an effort picks the provider’s own model id, and sets no effort', () => {
    const { groups, pick, onChange, onEffortChange } = picker();
    pick(groups[0]!.models[0]!, 'xhigh');
    expect(onChange).toHaveBeenCalledWith('antigravity:gemini-4-neon-xhigh');
    expect(onEffortChange).not.toHaveBeenCalled();
  });

  test('a stored level shows as its model and effort, and its effort can be changed', () => {
    const p = picker({ value: 'antigravity:gemini-4-neon-high', effort: '' });
    expect(p).toMatchObject({
      value: 'antigravity:gemini-4-neon',
      label: 'Gemini Neon',
      effort: 'high',
      effortLabel: 'High',
    });
    p.pickEffort('low');
    expect(p.onChange).toHaveBeenCalledWith('antigravity:gemini-4-neon-low');
  });

  test('a single level left by the visibility settings keeps its full name', () => {
    const { groups } = picker({
      groups: [antigravity(['gemini-4-neon-high', 'Gemini Neon (High)'])],
    });
    expect(groups[0]!.models.map((m) => m.label)).toEqual(['Gemini Neon (High)']);
  });

  test('a provider with an effort setting picks the model and the effort apart', () => {
    const claude = {
      provider: 'claude',
      providerLabel: 'Claude',
      models: [{ value: 'claude:sonnet', label: 'Sonnet' }],
    };
    const p = picker({ groups: [claude], effort: 'high' });
    expect(p).toMatchObject({ label: 'Sonnet', effortLabel: 'High' });
    p.pick(p.groups[0]!.models[0]!, 'low');
    expect(p.onChange).toHaveBeenCalledWith('claude:sonnet');
    expect(p.onEffortChange).toHaveBeenCalledWith('low');
  });

  test('a value that is not listed yet shows its id', () => {
    expect(picker({ value: 'antigravity:gemini-9', groups: [] }).label).toBe('gemini-9');
  });
});
