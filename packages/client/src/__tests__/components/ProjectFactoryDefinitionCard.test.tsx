/**
 * Component tests for `ProjectFactoryDefinitionPanel` (openspec
 * factory-definition-and-measurement, task 2.8): source badges, drop override
 * button, and invalid file error banner.
 */
import { describe, expect, test, vi } from 'bun:test';

import {
  FACTORY_DEFINABLE_FIELDS,
  type FactorySettingSources,
} from '@funny/shared/contracts/factory-definition';
import { fireEvent, render, screen } from '@testing-library/react';

import { ProjectFactoryDefinitionPanel } from '@/components/general-settings-project/ProjectFactoryDefinitionCard';

function defaultSources(overrides: Partial<FactorySettingSources> = {}): FactorySettingSources {
  const base = Object.fromEntries(
    FACTORY_DEFINABLE_FIELDS.map((field) => [field, 'default']),
  ) as FactorySettingSources;
  return { ...base, ...overrides };
}

describe('ProjectFactoryDefinitionPanel', () => {
  test('shows commit, source badges, and triggers drop override for member fields', () => {
    const onDrop = vi.fn();
    render(
      <ProjectFactoryDefinitionPanel
        definition={{ commit: 'abcdef1234567890', present: true, errors: [] }}
        settingSources={defaultSources({ maxConcurrent: 'member', autoMerge: 'repository' })}
        canSteer={true}
        droppingField={null}
        onDropOverride={onDrop}
      />,
    );

    expect(screen.getByTestId('factory-definition-commit')).toHaveTextContent('abcdef1');
    expect(screen.getByTestId('factory-source-badge-maxConcurrent')).toHaveTextContent('Member');
    expect(screen.getByTestId('factory-source-badge-autoMerge')).toHaveTextContent('Repository');

    fireEvent.click(screen.getByTestId('factory-drop-override-maxConcurrent'));
    expect(onDrop).toHaveBeenCalledWith('maxConcurrent');
    expect(screen.queryByTestId('factory-drop-override-autoMerge')).toBeNull();
  });

  test('renders validation errors when .funny/factory.yaml is invalid', () => {
    render(
      <ProjectFactoryDefinitionPanel
        definition={{
          commit: 'abcdef1234567890',
          present: true,
          errors: [
            '"enabled" is a member-only setting and cannot be declared in .funny/factory.yaml',
          ],
        }}
        settingSources={defaultSources()}
        canSteer={true}
        droppingField={null}
        onDropOverride={() => {}}
      />,
    );

    expect(screen.getByTestId('factory-definition-errors')).toHaveTextContent('enabled');
  });

  test('warns when stages.<step>.secrets lists a secret not present in project secrets', () => {
    render(
      <ProjectFactoryDefinitionPanel
        definition={{
          commit: 'abcdef1234567890',
          present: true,
          errors: [],
          missingSecrets: [{ stage: 'implement', secret: 'NPM_TOKEN' }],
        }}
        settingSources={defaultSources()}
        canSteer={true}
        droppingField={null}
        onDropOverride={() => {}}
      />,
    );

    expect(screen.getByTestId('factory-definition-missing-secrets')).toHaveTextContent('NPM_TOKEN');
    expect(screen.getByTestId('factory-definition-missing-secrets')).toHaveTextContent('implement');
  });
});
