import { describe, expect, mock, test } from 'bun:test';

import type { CodeTourCodeRef, CodeTourFlowDiagram } from '@funny/shared/contracts/code-tour';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { CodeTourEventCard } from '@/components/code-tour/CodeTourEventCard';
import { InteractiveFlowDiagram } from '@/components/code-tour/InteractiveFlowDiagram';

const sampleDiagram: CodeTourFlowDiagram = {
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
    const selected: CodeTourCodeRef[] = [];
    const onSelectRef = mock((ref: CodeTourCodeRef) => {
      selected.push(ref);
    });

    render(<InteractiveFlowDiagram diagram={sampleDiagram} onSelectRef={onSelectRef} />);

    expect(screen.getByText('Request Flow')).toBeTruthy();
    expect(screen.getByText('Route Handler')).toBeTruthy();
    expect(screen.getByText('Validator')).toBeTruthy();

    fireEvent.click(screen.getByTestId('code-tour-flow-node-n1'));
    expect(onSelectRef).toHaveBeenCalledTimes(1);
    expect(selected[0]).toEqual({ path: 'src/routes/save.ts', startLine: 14, endLine: 30 });
  });
});

describe('CodeTourEventCard', () => {
  test('displays codeTour metadata and open button', () => {
    render(
      <MemoryRouter>
        <CodeTourEventCard
          data={{
            codeTourId: 'wt-1',
            title: 'PR #99 Review',
            version: 2,
            stepCount: 4,
            fileCount: 6,
            riskCount: 1,
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText('PR #99 Review')).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.getByText('4 steps')).toBeTruthy();
    expect(screen.getByText('6 files')).toBeTruthy();
    expect(screen.getByText('1 risk')).toBeTruthy();
    expect(screen.getByTestId('code-tour-event-open')).toBeTruthy();
  });
});
