import { describe, expect, test, vi } from 'bun:test';

import type { PublicForm } from '@funny/shared/contracts/artifacts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { PublicFormPage } from '@/components/public-form/PublicFormPage';
import type { PublicFormsApi } from '@/lib/api/public-forms';

const form = (overrides: Partial<PublicForm> = {}): PublicForm => ({
  content: {
    title: 'Pricing discovery',
    purpose: 'Decide the launch price.',
    sections: [
      {
        title: 'Load',
        questions: [
          { id: 'q1', text: 'What load do you expect?', why: 'It sizes the deployment.' },
          { id: 'q2', text: 'Who approves discounts?' },
        ],
      },
    ],
  },
  answers: {},
  ...overrides,
});

function apiFor(value: PublicForm): PublicFormsApi & {
  saveAnswer: ReturnType<typeof vi.fn>;
  submit: ReturnType<typeof vi.fn>;
} {
  return {
    open: vi.fn().mockResolvedValue({ ok: true, value }),
    saveAnswer: vi.fn().mockResolvedValue({ ok: true, value: { ok: true, answered: 1 } }),
    submit: vi.fn().mockResolvedValue({ ok: true, value: { submittedAt: '2026-01-01T00:00:00Z' } }),
  };
}

const answerField = () => screen.getByTestId<HTMLTextAreaElement>('public-form-answer');

describe('PublicFormPage', () => {
  test('a first visit shows the introduction, then one question at a time', async () => {
    const api = apiFor(form());
    render(<PublicFormPage token="tok" api={api} />);

    await screen.findByTestId('public-form-intro');
    expect(screen.getByText('Decide the launch price.')).toBeTruthy();
    fireEvent.click(screen.getByTestId('public-form-start'));

    expect(screen.getByTestId('public-form-question-q1')).toBeTruthy();
    expect(screen.getByTestId('public-form-why').textContent).toContain('It sizes the deployment.');
    expect(screen.queryByTestId('public-form-question-q2')).toBeNull();
  });

  test('an answer is saved when the respondent moves on', async () => {
    const api = apiFor(form());
    render(<PublicFormPage token="tok" api={api} />);
    fireEvent.click(await screen.findByTestId('public-form-start'));

    fireEvent.change(answerField(), { target: { value: '10k rps' } });
    fireEvent.click(screen.getByTestId('public-form-next'));

    await screen.findByTestId('public-form-question-q2');
    expect(api.saveAnswer).toHaveBeenCalledWith('tok', { questionId: 'q1', answer: '10k rps' });
    expect(screen.getByTestId('public-form-count').textContent).toContain('1');

    // Going back shows what was saved, and leaving it unchanged saves nothing more.
    fireEvent.click(screen.getByTestId('public-form-back'));
    await screen.findByTestId('public-form-question-q1');
    expect(answerField().value).toBe('10k rps');
    fireEvent.click(screen.getByTestId('public-form-next'));
    await screen.findByTestId('public-form-question-q2');
    expect(api.saveAnswer).toHaveBeenCalledTimes(1);
  });

  test('skipping an empty question saves nothing', async () => {
    const api = apiFor(form());
    render(<PublicFormPage token="tok" api={api} />);
    fireEvent.click(await screen.findByTestId('public-form-start'));
    fireEvent.click(screen.getByTestId('public-form-next'));
    await screen.findByTestId('public-form-question-q2');
    expect(api.saveAnswer).not.toHaveBeenCalled();
  });

  test('a failed save keeps the respondent on the question with their text', async () => {
    const api = apiFor(form());
    api.saveAnswer.mockResolvedValueOnce({ ok: false, error: { kind: 'network' } });
    render(<PublicFormPage token="tok" api={api} />);
    fireEvent.click(await screen.findByTestId('public-form-start'));

    fireEvent.change(answerField(), { target: { value: 'my answer' } });
    fireEvent.click(screen.getByTestId('public-form-next'));

    await screen.findByTestId('public-form-error');
    expect(screen.getByTestId('public-form-question-q1')).toBeTruthy();
    expect(answerField().value).toBe('my answer');

    // Trying again saves and moves on.
    fireEvent.click(screen.getByTestId('public-form-next'));
    await screen.findByTestId('public-form-question-q2');
    expect(api.saveAnswer).toHaveBeenCalledTimes(2);
  });

  test('Ctrl+Enter moves on', async () => {
    const api = apiFor(form());
    render(<PublicFormPage token="tok" api={api} />);
    fireEvent.click(await screen.findByTestId('public-form-start'));
    fireEvent.change(answerField(), { target: { value: 'x' } });
    fireEvent.keyDown(answerField(), { key: 'Enter', ctrlKey: true });
    await screen.findByTestId('public-form-question-q2');
  });

  test('a return visit opens on the first unanswered question', async () => {
    const api = apiFor(form({ answers: { q1: 'done before' } }));
    render(<PublicFormPage token="tok" api={api} />);
    await screen.findByTestId('public-form-question-q2');
    expect(screen.queryByTestId('public-form-intro')).toBeNull();
  });

  test('the closing screen sends the answers', async () => {
    const api = apiFor(form({ answers: { q1: 'a', q2: 'b' } }));
    render(<PublicFormPage token="tok" api={api} />);
    fireEvent.click(await screen.findByTestId('public-form-submit'));
    await waitFor(() => expect(screen.queryByTestId('public-form-submit')).toBeNull());
    expect(api.submit).toHaveBeenCalledWith('tok');
    expect(screen.getByTestId('public-form-done').textContent).toContain('sent');
  });

  test('a revoked or unknown link says so and shows no form', async () => {
    const api = apiFor(form());
    (api.open as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      error: { kind: 'not-found' },
    });
    render(<PublicFormPage token="tok" api={api} />);
    await screen.findByTestId('public-form-unavailable');
    expect(screen.queryByTestId('public-form-intro')).toBeNull();
  });

  test("the form's text is rendered as text, never as markup", async () => {
    const hostile = form();
    hostile.content.title = '<img src=x onerror=alert(1)>';
    render(<PublicFormPage token="tok" api={apiFor(hostile)} />);
    await screen.findByTestId('public-form-intro');
    expect(document.querySelector('img')).toBeNull();
  });
});
