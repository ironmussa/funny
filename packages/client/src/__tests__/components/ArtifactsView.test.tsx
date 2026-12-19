import { beforeEach, describe, expect, test } from 'bun:test';

import { fireEvent, screen } from '@testing-library/react';

import { linkState } from '@/components/artifacts/ArtifactDetail';
import { ArtifactsView } from '@/components/artifacts/ArtifactsView';
import { buildArtifact, seedArtifacts } from '@/data/artifacts/testing';
import { createDataLayer } from '@/data/data-layer';
import { replaceDataLayer } from '@/data/runtime';

import { renderWithProviders } from '../helpers/render';

const link = (overrides = {}) => ({
  id: 'link-1',
  createdAt: '2026-11-20T00:00:00.000Z',
  answered: 0,
  ...overrides,
});

beforeEach(() => {
  replaceDataLayer(createDataLayer({ userId: null }));
});

describe('linkState', () => {
  test('follows what the server recorded, revoked first', () => {
    expect(linkState(link())).toBe('not-opened');
    expect(linkState(link({ openedAt: 'x' }))).toBe('opened');
    expect(linkState(link({ openedAt: 'x', answered: 3 }))).toBe('in-progress');
    expect(linkState(link({ answered: 3, submittedAt: 'x' }))).toBe('completed');
    expect(linkState(link({ answered: 3, submittedAt: 'x', revokedAt: 'x' }))).toBe('revoked');
  });
});

describe('ArtifactsView', () => {
  test('lists the artifacts and shows the first one with its answers', async () => {
    seedArtifacts([
      buildArtifact(),
      buildArtifact({ id: 'artifact-2', title: 'Onboarding discovery', links: [], responses: [] }),
    ]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts' });

    expect(await screen.findByTestId('artifact-item-artifact-1')).toBeTruthy();
    expect(screen.getByTestId('artifact-item-artifact-2')).toBeTruthy();
    expect(screen.getByTestId('artifact-detail-artifact-1')).toBeTruthy();
    expect(screen.getByTestId('artifact-answer-q1').textContent).toBe('10k requests per second');
    // The unanswered question is listed too.
    expect(screen.getByTestId('artifact-answers').textContent).toContain('Who approves discounts?');
  });

  test('a board is listed with its version and shown drawn, not as a form', async () => {
    seedArtifacts([
      buildArtifact(),
      buildArtifact({
        id: 'board-1',
        type: 'board',
        title: 'Checkout flow',
        version: 3,
        links: [],
      }),
    ]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts' });
    const item = await screen.findByTestId('artifact-item-board-1');
    expect(item.textContent).toContain('Board, version 3');
    fireEvent.click(item);
    expect(await screen.findByTestId('artifact-detail-board-1')).toBeTruthy();
    // No form detail: no answers list for a board.
    expect(screen.queryByTestId('artifact-answers')).toBeNull();
  });

  test('choosing another artifact shows it', async () => {
    seedArtifacts([
      buildArtifact(),
      buildArtifact({ id: 'artifact-2', title: 'Onboarding discovery', links: [], responses: [] }),
    ]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts' });
    fireEvent.click(await screen.findByTestId('artifact-item-artifact-2'));
    expect(await screen.findByTestId('artifact-detail-artifact-2')).toBeTruthy();
  });

  test('the project scope narrows the list', async () => {
    seedArtifacts([
      buildArtifact({ projectId: 'p1' }),
      buildArtifact({ id: 'artifact-2', projectId: 'p2' }),
      buildArtifact({ id: 'artifact-3' }),
    ]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts?projects=p2' });
    expect(await screen.findByTestId('artifact-item-artifact-2')).toBeTruthy();
    expect(screen.queryByTestId('artifact-item-artifact-1')).toBeNull();
    expect(screen.queryByTestId('artifact-item-artifact-3')).toBeNull();
  });

  test("a respondent's answer is rendered as text", async () => {
    seedArtifacts([
      buildArtifact({
        responses: [{ linkId: 'link-1', answers: { q1: '<img src=x onerror=1>' } }],
      }),
    ]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts' });
    await screen.findByTestId('artifact-answer-q1');
    expect(document.querySelector('img')).toBeNull();
  });

  test('with nothing made yet, it says so', async () => {
    seedArtifacts([]);
    renderWithProviders(<ArtifactsView />, { route: '/artifacts' });
    expect(await screen.findByTestId('artifacts-empty')).toBeTruthy();
  });
});
