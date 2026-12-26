import { afterEach, beforeEach, expect, test, vi, mock } from 'bun:test';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { err, ok } from 'neverthrow';

const HOME = '/home/me';
const OUTSIDE = '/mnt/windows/Users/me/Downloads';

const mocks = (() => ({
  browseRoots: vi.fn(),
  browseList: vi.fn(),
  addAllowedBrowseRoot: vi.fn(),
  toastError: vi.fn(),
}))();
mock.module('@/lib/api', () => ({ api: mocks }));
mock.module('@/components/ui/toast', () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}));
mock.module('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${Object.values(values).join(' ')}` : key,
  }),
}));

const { FolderPicker } = await import('@/components/FolderPicker');

const listing = (path: string) =>
  ok({ path, parent: null, dirs: [{ name: 'a', path: `${path}/a` }] });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.browseRoots.mockResolvedValue(ok({ roots: [], home: HOME }));
  mocks.browseList.mockImplementation(async (path: string) =>
    path === OUTSIDE
      ? err({ type: 'FORBIDDEN', message: 'outside', code: 'outside-home' })
      : listing(path),
  );
});

afterEach(cleanup);

async function typePath(path: string) {
  const search = await screen.findByTestId('folder-picker-search');
  fireEvent.change(search, { target: { value: path } });
  fireEvent.keyDown(search, { key: 'Enter' });
}

test('a folder outside home shows one message with "Allow this location", not a toast', async () => {
  render(<FolderPicker onSelect={vi.fn()} onClose={vi.fn()} />);
  await typePath(OUTSIDE);
  await typePath(OUTSIDE);

  const notices = await screen.findAllByTestId('folder-picker-refusal');
  expect(notices).toHaveLength(1);
  expect(notices[0].textContent).toContain(OUTSIDE);
  expect(notices[0].textContent).toContain(HOME);
  expect(mocks.toastError).not.toHaveBeenCalled();
});

test('allowing the location saves it on the runner and opens it', async () => {
  mocks.addAllowedBrowseRoot.mockImplementation(async (path: string) => {
    mocks.browseList.mockImplementation(async (p: string) => listing(p));
    return ok({ roots: [{ path, source: 'saved' }], home: HOME, added: path });
  });
  render(<FolderPicker onSelect={vi.fn()} onClose={vi.fn()} />);
  await typePath(OUTSIDE);

  fireEvent.click(await screen.findByTestId('folder-picker-allow-location'));

  await waitFor(() => expect(screen.queryByTestId('folder-picker-refusal')).toBeNull());
  expect(mocks.addAllowedBrowseRoot).toHaveBeenCalledWith(OUTSIDE);
  expect(mocks.browseList).toHaveBeenLastCalledWith(OUTSIDE);
});

test('another failure shows its message without the allow button', async () => {
  mocks.browseList.mockImplementation(async (path: string) =>
    path === '/etc' ? err({ type: 'FORBIDDEN', message: 'Access denied' }) : listing(path),
  );
  render(<FolderPicker onSelect={vi.fn()} onClose={vi.fn()} />);
  await typePath('/etc');

  expect((await screen.findByTestId('folder-picker-refusal')).textContent).toContain(
    'Access denied',
  );
  expect(screen.queryByTestId('folder-picker-allow-location')).toBeNull();
});

test('the picker fills a phone screen and keeps its panel size from md up', async () => {
  render(<FolderPicker onSelect={vi.fn()} onClose={vi.fn()} />);

  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveClass('h-dvh', 'w-screen', 'max-w-none', 'md:h-[70vh]', 'md:max-w-[60vw]');
  expect(dialog).not.toHaveClass('max-w-[60vw]');
});
