import type { Meta, StoryObj } from '@storybook/react-vite';
import { Folder, GitBranch } from 'lucide-react';

import { PowerlineBar } from '@/components/ui/powerline-bar';

const meta = {
  title: 'UI/PowerlineBar',
  component: PowerlineBar,
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
  argTypes: {
    size: {
      control: 'select',
      options: ['sm', 'md'],
    },
  },
} satisfies Meta<typeof PowerlineBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    segments: [
      {
        key: 'project',
        icon: Folder,
        label: 'funny',
        iconColor: '#7CB9E8',
        tooltip: 'Project: funny',
      },
      { key: 'branch', icon: GitBranch, label: 'main', tooltip: 'Branch: main' },
    ],
  },
};

export const SingleSegment: Story = {
  args: {
    segments: [{ key: 'branch', icon: GitBranch, label: 'main' }],
  },
};

export const SmallSize: Story = {
  args: {
    size: 'sm',
    segments: [
      { key: 'project', icon: Folder, label: 'backend', iconColor: '#f59e0b' },
      { key: 'branch', icon: GitBranch, label: 'develop' },
    ],
  },
};

export const MediumSize: Story = {
  args: {
    size: 'md',
    segments: [
      { key: 'project', icon: Folder, label: 'backend', iconColor: '#f59e0b' },
      { key: 'branch', icon: GitBranch, label: 'develop' },
    ],
  },
};

export const LongLabels: Story = {
  args: {
    className: 'max-w-64',
    segments: [
      { key: 'project', icon: Folder, label: 'my-very-long-project-name', iconColor: '#8b5cf6' },
      {
        key: 'branch',
        icon: GitBranch,
        label: 'feat/implement-powerline-component-stories',
      },
    ],
  },
};

export const ManySegments: Story = {
  args: {
    segments: [
      { key: 'org', label: 'acme-corp' },
      { key: 'project', icon: Folder, label: 'frontend', iconColor: '#2563eb' },
      { key: 'branch', icon: GitBranch, label: 'main' },
      { key: 'worktree', icon: GitBranch, label: 'feat/auth' },
    ],
  },
};

export const ProjectColors: Story = {
  args: { segments: [] },
  render: () => (
    <div className="flex flex-col gap-3">
      {[
        { project: 'frontend', branch: 'main', iconColor: '#3b82f6' },
        { project: 'backend', branch: 'develop', iconColor: '#10b981' },
        { project: 'infra', branch: 'release/v2', iconColor: '#f59e0b' },
      ].map(({ project, branch, iconColor }) => (
        <PowerlineBar
          key={project}
          segments={[
            { key: 'project', icon: Folder, label: project, iconColor },
            { key: 'branch', icon: GitBranch, label: branch },
          ]}
        />
      ))}
    </div>
  ),
};
