/**
 * The public form routes (openspec form-artifacts). A respondent has no
 * session: these calls send no cookie and do not go through `request()`, whose
 * 401 handling and organization headers belong to the signed-in app.
 */

import {
  publicFormRefusal,
  type PublicForm,
  type PublicFormSaved,
  type SaveFormAnswerBody,
} from '@funny/shared/contracts/artifacts';

export type PublicFormFailure =
  /** The link is revoked or never existed. */
  | { kind: 'not-found' }
  /** The server refused the request and said why. */
  | { kind: 'refused'; message: string }
  /** No answer from the server. */
  | { kind: 'network' };

export type PublicFormResult<T> = { ok: true; value: T } | { ok: false; error: PublicFormFailure };

async function call<T>(path: string, init?: RequestInit): Promise<PublicFormResult<T>> {
  let response: Response;
  try {
    response = await fetch(`/api/public/forms/${path}`, {
      ...init,
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    return { ok: false, error: { kind: 'network' } };
  }
  if (response.status === 404) return { ok: false, error: { kind: 'not-found' } };
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const refusal = publicFormRefusal.safeParse(body);
    const message = refusal.success ? refusal.data.error : `HTTP ${response.status}`;
    return { ok: false, error: { kind: 'refused', message } };
  }
  return { ok: true, value: body };
}

export interface PublicFormsApi {
  open(token: string): Promise<PublicFormResult<PublicForm>>;
  saveAnswer(token: string, body: SaveFormAnswerBody): Promise<PublicFormResult<PublicFormSaved>>;
  submit(token: string): Promise<PublicFormResult<{ submittedAt: string }>>;
}

export const publicFormsApi: PublicFormsApi = {
  open: (token) => call(encodeURIComponent(token)),
  saveAnswer: (token, body) =>
    call(`${encodeURIComponent(token)}/answers`, { method: 'PUT', body: JSON.stringify(body) }),
  submit: (token) => call(`${encodeURIComponent(token)}/submit`, { method: 'POST' }),
};
