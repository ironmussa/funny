import { beforeEach, describe, expect, mock, test, vi } from 'bun:test';

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { okAsync } from 'neverthrow';

const api = {
  bootstrap: vi.fn(),
  getMyRunners: vi.fn(),
  getRunnerEnrollment: vi.fn(),
  approveRunnerEnrollment: vi.fn(),
};
mock.module('@/lib/api', () => ({ api }));
mock.module('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { RunnerOnboardingBanner } = await import('@/components/RunnerOnboardingBanner');

describe('RunnerOnboardingBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.bootstrap.mockReturnValue(okAsync({ mode: 'team' }));
    api.getMyRunners.mockReturnValue(okAsync({ runners: [] }));
    api.getRunnerEnrollment.mockReturnValue(
      okAsync({ userCode: 'WXYZ-1234', hostname: 'dev-box', os: 'linux', ip: '10.0.0.1' }),
    );
    api.approveRunnerEnrollment.mockReturnValue(okAsync({ ok: true }));
  });

  test('links a runner by its code in the dialog, and then goes away', async () => {
    render(<RunnerOnboardingBanner />);
    fireEvent.click(await screen.findByTestId('runner-onboarding-connect'));

    fireEvent.change(await screen.findByTestId('link-runner-code'), {
      target: { value: 'WXYZ-1234' },
    });
    fireEvent.click(screen.getByTestId('link-runner-submit'));
    await screen.findByText(/dev-box/);

    api.getMyRunners.mockReturnValue(okAsync({ runners: [{ runnerId: 'r1' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => {
      expect(screen.queryByTestId('runner-onboarding-banner')).toBeNull();
    });
    expect(api.approveRunnerEnrollment).toHaveBeenCalledWith('WXYZ-1234');
    expect(screen.queryByTestId('connect-runner-card')).toBeNull();
  });
});
