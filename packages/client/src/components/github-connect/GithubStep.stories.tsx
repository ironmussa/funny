import type { Meta, StoryObj } from '@storybook/react-vite';

import { buildGithubConnection, seedGithubAppAccounts } from '@/data/github-connection/testing';

import { GithubStep } from './GithubStep';

/** The one step a user lacks to connect GitHub: a story per step the server answers. */
const meta = {
  title: 'GitHub/GithubStep',
  component: GithubStep,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof GithubStep>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CreateApp: Story = {
  args: { status: buildGithubConnection({ step: 'create-app', login: null, connection: null }) },
  loaders: [
    () => seedGithubAppAccounts({ proposed: { login: 'acme', type: 'org' }, otherUsers: true }),
  ],
};

export const AddClientSecret: Story = {
  args: { status: buildGithubConnection({ step: 'add-client-secret', connection: null }) },
};

export const AskAdmin: Story = {
  args: { status: buildGithubConnection({ step: 'ask-admin', connection: null }) },
};

export const Authorize: Story = {
  args: { status: buildGithubConnection({ step: 'authorize', connection: null }) },
};

export const ConnectionEnded: Story = {
  args: { status: buildGithubConnection({ step: 'authorize', connection: 'revoked' }) },
};

export const ChooseRepositories: Story = {
  args: { status: buildGithubConnection({ step: 'choose-repositories' }) },
};

export const ChooseOnInstallation: Story = {
  args: {
    status: buildGithubConnection({
      step: 'choose-repositories',
      manageUrl: 'https://github.com/settings/installations/1',
    }),
  },
};

export const PrivateApp: Story = {
  args: {
    status: buildGithubConnection({
      step: 'choose-repositories',
      makePublicUrl: 'https://github.com/settings/apps/funny',
    }),
  },
};

export const WaitingApproval: Story = {
  args: { status: buildGithubConnection({ step: 'waiting-approval' }) },
};

export const Ready: Story = { args: { status: buildGithubConnection() } };
