import { describe, expect, mock, test } from 'bun:test';

import type {
  WalkthroughCodeRef,
  WalkthroughFlowDiagram,
} from '@funny/shared/contracts/walkthrough';
import { fireEvent, render, screen } from '@testing-library/react';

import { InteractiveFlowDiagram } from '@/components/walkthrough/InteractiveFlowDiagram';
import { WalkthroughEventCard } from '@/components/walkthrough/WalkthroughEventCard';

const sampleDiagram: WalkthroughFlowDiagram = {
  title: 'Request Flow',
  direction: 'LR',
  nodes: [
    {
      id: 'n1',
      label: 'Route Handler',
      sublabel: 'POST /save',
      kind: 'entry',
      ref: { path: 'src/routes/save.ts', startLine: 14, endLine: 30 },
    },
    {
      id: 'n2',
      label: 'Validator',
      kind: 'decision',
      ref: { path: 'src/schema.ts', startLine: 5 },
    },
  ],
  edges: [
    { from: 'n1', to: 'n2', label: 'parse', style: 'solid' },
    // Back-edge to verify cycle safety
    { from: 'n2', to: 'n1', label: 'retry', style: 'dashed' },
  ],
};

describe('InteractiveFlowDiagram', () => {
  test('renders nodes and fires onSelectRef when a linked node is clicked', () => {
    const selected: WalkthroughCodeRef[] = [];
    const onSelectRef = mock((ref: WalkthroughCodeRef) => {
      selected.push(ref);
    });

    render(<InteractiveFlowDiagram diagram={sampleDiagram} onSelectRef={onSelectRef} />);

    expect(screen.getByText('Request Flow')).toBeTruthy();
    expect(screen.getByText('Route Handler')).toBeTruthy();
    expect(screen.getByText('Validator')).toBeTruthy();

    fireEvent.click(screen.getByTestId('walkthrough-flow-node-n1'));
    expect(onSelectRef).toHaveBeenCalledTimes(1);
    expect(selected[0]).toEqual({ path: 'src/routes/save.ts', startLine: 14, endLine: 30 });
  });
});

describe('WalkthroughEventCard', () => {
  test('displays walkthrough metadata and open button', () => {
    render(
      <WalkthroughEventCard
        data={{
          walkthroughId: 'wt-1',
          title: 'PR #99 Review',
          version: 2,
          stepCount: 4,
          fileCount: 6,
          riskCount: 1,
        }}
      />,
    );

    expect(screen.getByText('PR #99 Review')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.getByText('4 steps')).toBeTruthy();
    expect(screen.getByText('6 files')).toBeTruthy();
    expect(screen.getByText('1 risk')).toBeTruthy();
    expect(screen.getByTestId('walkthrough-event-open')).toBeTruthy();
  });
});
