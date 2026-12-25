/**
 * The page a respondent sees for a form link, `/f/<token>` (openspec
 * form-artifacts): one question per screen. It is rendered before the session
 * check: a respondent has no account, and the page reads nothing but the form.
 *
 * Everything the form carries is another person's text and is rendered as
 * text. An answer is saved when the respondent leaves its question; a failed
 * save keeps them on it.
 */

import type { PublicForm } from '@funny/shared/contracts/artifacts';
import { FORM_MAX_ANSWER_LENGTH } from '@funny/shared/contracts/artifacts';
import { ArrowLeft, ArrowRight, Check, CircleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { LoadingState } from '@/components/ui/loading-state';
import { Progress } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { changeLanguage, SUPPORTED_LANGUAGES } from '@/i18n/config';
import {
  publicFormsApi,
  type PublicFormFailure,
  type PublicFormsApi,
} from '@/lib/api/public-forms';
import {
  answeredCount,
  firstUnanswered,
  initialStep,
  nextStep,
  previousStep,
  questionIndex,
  questionSteps,
  stepProgress,
  type FormQuestionStep,
  type FormStep,
} from '@/lib/public-form/steps';

interface Props {
  token: string;
  /** The routes to call; tests pass their own. */
  api?: PublicFormsApi;
}

type Load =
  | { state: 'loading' }
  | { state: 'failed'; error: PublicFormFailure }
  | { state: 'ready'; form: PublicForm };

/** The browser's language when funny has it, so the page's own words match the reader. */
function browserLanguage(): string | null {
  const code = navigator.language?.slice(0, 2).toLowerCase();
  return SUPPORTED_LANGUAGES.some((language) => language === code) ? code : null;
}

export function PublicFormPage({ token, api = publicFormsApi }: Props) {
  const { t } = useTranslation();
  const [load, setLoad] = useState<Load>({ state: 'loading' });

  useEffect(() => {
    const language = browserLanguage();
    if (language) void changeLanguage(language);
  }, []);

  useEffect(() => {
    let current = true;
    void api.open(token).then((result) => {
      if (!current) return;
      setLoad(
        result.ok
          ? { state: 'ready', form: result.value }
          : { state: 'failed', error: result.error },
      );
    });
    return () => {
      current = false;
    };
  }, [api, token]);

  return (
    <main
      className="bg-background text-foreground flex min-h-screen flex-col"
      data-testid="public-form"
    >
      {load.state === 'loading' && <LoadingState label={t('publicForm.loading', 'Loading…')} />}
      {load.state === 'failed' && <FormUnavailable error={load.error} />}
      {load.state === 'ready' && <FormSteps token={token} api={api} form={load.form} />}
    </main>
  );
}

function FormUnavailable({ error }: { error: PublicFormFailure }) {
  const { t } = useTranslation();
  const message =
    error.kind === 'not-found'
      ? t(
          'publicForm.notFound',
          'This link is not valid any more. Ask the person who sent it for a new one.',
        )
      : t(
          'publicForm.unavailable',
          'The form could not be loaded. Check your connection and reload the page.',
        );
  return (
    <div
      className="m-auto flex max-w-md flex-col items-center gap-3 p-6 text-center"
      data-testid="public-form-unavailable"
    >
      <CircleAlert className="text-muted-foreground size-8" aria-hidden />
      <p className="text-muted-foreground text-base">{message}</p>
    </div>
  );
}

interface StepsProps {
  token: string;
  api: PublicFormsApi;
  form: PublicForm;
}

function FormSteps({ token, api, form }: StepsProps) {
  const { t } = useTranslation();
  const steps = useMemo(() => questionSteps(form.content), [form.content]);
  const [answers, setAnswers] = useState<Record<string, string>>(form.answers);
  const [submitted, setSubmitted] = useState(Boolean(form.submittedAt));
  const [step, setStep] = useState<FormStep>(() =>
    initialStep(steps, form.answers, Boolean(form.submittedAt)),
  );
  const index = questionIndex(step);
  const current = index === null ? undefined : steps[index];
  const [draft, setDraft] = useState(() =>
    current ? (form.answers[current.question.id] ?? '') : '',
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const show = useCallback(
    (target: FormStep, saved: Record<string, string>) => {
      const targetIndex = questionIndex(target);
      const question = targetIndex === null ? undefined : steps[targetIndex]?.question;
      setDraft(question ? (saved[question.id] ?? '') : '');
      setFailure(null);
      setStep(target);
    },
    [steps],
  );

  /** Save the question on screen if it changed, then show `target`. A failed save stays. */
  const leaveTo = useCallback(
    async (target: FormStep) => {
      if (busy) return;
      if (!current || draft === (answers[current.question.id] ?? '')) {
        show(target, answers);
        return;
      }
      setBusy(true);
      setFailure(null);
      const saved = await api.saveAnswer(token, { questionId: current.question.id, answer: draft });
      setBusy(false);
      if (!saved.ok) {
        setFailure(
          saved.error.kind === 'refused'
            ? saved.error.message
            : t(
                'publicForm.saveFailed',
                'Your answer was not saved. Check your connection and try again.',
              ),
        );
        return;
      }
      const next = { ...answers, [current.question.id]: draft };
      setAnswers(next);
      show(target, next);
    },
    [answers, api, busy, current, draft, show, t, token],
  );

  const submit = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const result = await api.submit(token);
    setBusy(false);
    if (result.ok) setSubmitted(true);
    else
      setFailure(
        t('publicForm.submitFailed', 'Your answers are saved, but could not be sent. Try again.'),
      );
  }, [api, busy, t, token]);

  const total = steps.length;
  const answered = answeredCount(steps, answers);

  return (
    <>
      <header className="bg-background sticky top-0 z-10 flex flex-col gap-2 px-6 pt-4">
        <div className="text-muted-foreground flex items-center justify-between gap-4 text-sm">
          <span className="truncate" data-testid="public-form-title">
            {form.content.title}
          </span>
          <span className="shrink-0 tabular-nums" data-testid="public-form-count">
            {t('publicForm.answeredCount', '{{answered}} of {{total}} answered', {
              answered,
              total,
            })}
          </span>
        </div>
        <Progress value={stepProgress(step, total)} size="thin" aria-label={form.content.title} />
      </header>

      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-6 px-6 py-10">
        {step === 'intro' && <Intro form={form} total={total} onStart={() => show(0, answers)} />}
        {current && (
          <Question
            key={current.question.id}
            step={current}
            total={total}
            draft={draft}
            busy={busy}
            failure={failure}
            onDraft={setDraft}
            onBack={() => void leaveTo(previousStep(step, total))}
            onNext={() => void leaveTo(nextStep(step, total))}
          />
        )}
        {step === 'done' && (
          <Done
            answered={answered}
            total={total}
            submitted={submitted}
            busy={busy}
            failure={failure}
            onReview={() => {
              const unanswered = firstUnanswered(steps, answers);
              show(unanswered === -1 ? 0 : unanswered, answers);
            }}
            onSubmit={() => void submit()}
          />
        )}
      </div>
    </>
  );
}

function Intro({ form, total, onStart }: { form: PublicForm; total: number; onStart: () => void }) {
  const { t } = useTranslation();
  const { content } = form;
  const fromTo = [
    content.from && t('publicForm.from', 'From {{name}}', { name: content.from }),
    content.to && t('publicForm.to', 'For {{name}}', { name: content.to }),
  ].filter(Boolean);
  return (
    <section className="flex flex-col gap-5" data-testid="public-form-intro">
      <h1 className="text-3xl font-semibold tracking-tight">{content.title}</h1>
      {fromTo.length > 0 && <p className="text-muted-foreground text-sm">{fromTo.join(' · ')}</p>}
      {content.purpose && <p className="text-lg">{content.purpose}</p>}
      {content.context && <p className="text-muted-foreground text-base">{content.context}</p>}
      {content.howToAnswer && (
        <p className="text-muted-foreground text-base">{content.howToAnswer}</p>
      )}
      {content.answersUse && (
        <p className="text-muted-foreground text-sm">
          {t('publicForm.answersUse', 'How your answers will be used: {{use}}', {
            use: content.answersUse,
          })}
        </p>
      )}
      <p className="text-muted-foreground text-sm">
        {t(
          'publicForm.introHint',
          '{{total}} questions, one at a time. Every answer is saved as you go: you can close this page and come back with the same link.',
          { total },
        )}
      </p>
      <div>
        <Button size="lg" onClick={onStart} data-testid="public-form-start" autoFocus>
          {t('publicForm.start', 'Start')}
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </section>
  );
}

interface QuestionProps {
  step: FormQuestionStep;
  total: number;
  draft: string;
  busy: boolean;
  failure: string | null;
  onDraft: (value: string) => void;
  onBack: () => void;
  onNext: () => void;
}

function Question({ step, total, draft, busy, failure, onDraft, onBack, onNext }: QuestionProps) {
  const { t } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const hasText = draft.trim() !== '';

  useEffect(() => {
    field.current?.focus();
  }, []);

  return (
    <section
      className="animate-in fade-in slide-in-from-bottom-2 flex flex-col gap-4 duration-300"
      data-testid={`public-form-question-${step.question.id}`}
    >
      <p className="text-muted-foreground text-sm">
        <span className="tabular-nums">
          {t('publicForm.position', '{{position}} of {{total}}', {
            position: step.position,
            total,
          })}
        </span>
        {' · '}
        {step.section}
      </p>
      <h2 className="text-2xl leading-snug font-medium whitespace-pre-wrap">
        {step.question.text}
      </h2>
      {step.question.why && (
        <p className="text-muted-foreground text-sm" data-testid="public-form-why">
          {t('publicForm.why', 'Why we ask: {{why}}', { why: step.question.why })}
        </p>
      )}
      <Textarea
        ref={field}
        // 16px: a phone zooms into a field with smaller text.
        textSize="base"
        value={draft}
        maxLength={FORM_MAX_ANSWER_LENGTH}
        rows={6}
        disabled={busy}
        placeholder={t('publicForm.placeholder', 'Your answer. "I don\'t know" is useful too.')}
        aria-label={step.question.text}
        data-testid="public-form-answer"
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onNext();
          }
        }}
      />
      {failure && (
        <p role="alert" className="text-destructive text-sm" data-testid="public-form-error">
          {failure}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button variant="outline" onClick={onBack} disabled={busy} data-testid="public-form-back">
          <ArrowLeft aria-hidden />
          {t('publicForm.back', 'Back')}
        </Button>
        <Button onClick={onNext} disabled={busy} data-testid="public-form-next">
          {busy && <Spinner />}
          {failure
            ? t('publicForm.retry', 'Try again')
            : hasText
              ? t('publicForm.next', 'Next')
              : t('publicForm.skip', 'Skip')}
          {!busy && <ArrowRight aria-hidden />}
        </Button>
        <span className="text-muted-foreground ml-auto hidden items-center gap-1 text-xs sm:flex">
          <Kbd>Ctrl</Kbd>
          <Kbd>Enter</Kbd>
        </span>
      </div>
    </section>
  );
}

interface DoneProps {
  answered: number;
  total: number;
  submitted: boolean;
  busy: boolean;
  failure: string | null;
  onReview: () => void;
  onSubmit: () => void;
}

function Done({ answered, total, submitted, busy, failure, onReview, onSubmit }: DoneProps) {
  const { t } = useTranslation();
  const left = total - answered;
  return (
    <section className="flex flex-col gap-5" data-testid="public-form-done">
      <h2 className="flex items-center gap-2 text-3xl font-semibold tracking-tight">
        {submitted && <Check className="text-status-success size-7" aria-hidden />}
        {submitted
          ? t('publicForm.sentTitle', 'Thank you. Your answers were sent.')
          : t('publicForm.doneTitle', 'That was the last question.')}
      </h2>
      <p className="text-muted-foreground text-base">
        {left === 0
          ? t('publicForm.allAnswered', 'You answered all {{total}} questions.', { total })
          : t(
              'publicForm.someLeft',
              'You answered {{answered}} of {{total}} questions. {{left}} have no answer yet.',
              { answered, total, left },
            )}
      </p>
      {submitted && (
        <p className="text-muted-foreground text-sm">
          {t(
            'publicForm.sentHint',
            'You can still change an answer with this same link. You may close this page.',
          )}
        </p>
      )}
      {failure && (
        <p role="alert" className="text-destructive text-sm" data-testid="public-form-error">
          {failure}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          onClick={onReview}
          disabled={busy}
          data-testid="public-form-review"
        >
          <ArrowLeft aria-hidden />
          {left === 0
            ? t('publicForm.review', 'Review my answers')
            : t('publicForm.reviewLeft', 'Go to the unanswered questions')}
        </Button>
        {!submitted && (
          <Button onClick={onSubmit} disabled={busy} data-testid="public-form-submit">
            {busy && <Spinner />}
            {t('publicForm.submit', 'Send my answers')}
          </Button>
        )}
      </div>
    </section>
  );
}
