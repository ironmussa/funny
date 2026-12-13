# Tasks

## 1. Shared: contract and parser

- [x] 1.1 Add `contracts/artifacts.ts` (types, form content schema, inputs, limits) and `contracts/questionnaire-markdown.ts` (`parseQuestionnaireMarkdown`, `renderAnsweredQuestionnaire`); verify with unit tests for the template, a 50-question batch, list-item and catch-all themes, refusals, and a parse → render → parse round trip with hostile answer text

## 2. Server: storage, owner API, public routes

- [x] 2.1 Add `artifacts`, `artifact_links`, `artifact_answers` to both schemas and a migration; verify the schema drift, foreign-key index and export-list tests pass
- [x] 2.2 Add `services/artifacts/` (create form, list, get, delete, links, answers, export) returning `ResultAsync`, with audit records; verify with service tests for ownership, link limits, revoke compare-and-set and answer validation
- [x] 2.3 Add the `artifacts` tRPC router and port; verify with a route test covering create, another user's 404 and an unviewable project's 404
- [x] 2.4 Add `/api/public/forms/:token` routes before the session middleware with rate and body limits; verify with route tests for read, save, resume, submit, unknown question, revoked link, oversized body and that no session is needed

## 3. Client

- [x] 3.1 Build the public form page at `/f/:token` (pure step model + component) rendered before the session check; verify with unit tests for the step model (resume position, back, skip) and a component test for save-on-leave and the failed-save retry
- [x] 3.2 Add `data/artifacts/` and the `artifacts` single view (list, detail, new form, links, export, delete) with en/es/pt strings; verify with component tests and that `bun run lint` passes

## 4. Agent command

- [x] 4.1 Declare `data:create_form_artifact` and `data:get_artifact_answers` (proto, catalog, samples, server handlers that act as the thread owner); verify with handler tests and the data-scope tests
- [x] 4.2 Add the agent API routes, the per-thread agent API token, the `funny-artifact` shim and `canUseArtifactCommand`; verify with tests that run the real command (create, answers, refusal, revoked token), the read-only and sandbox refusals and the environment of each
- [x] 4.3 Add `skills/to-form/SKILL.md`

## 5. Integration

- [x] 5.1 Document artifacts in `openwiki/` and CLAUDE.md; run `bun run lint`, `bun run typecheck` and the affected suites
- [x] 5.2 Manual check on a dev stack: create a form from a real `to-questionnaire` file in a thread, answer it from a browser with no session, export the answers
  - 2026-12-13, Codex `gpt-5.6-terra` on an isolated instance: `"$FUNNY_ARTIFACT" form` turned a `to-questionnaire` file into a 3-question form with a one-time link; the three answers were saved and submitted through `/api/public/forms/:token` with no session (the submit needs a browser `Origin`, as the CSRF guard asks), and `"$FUNNY_ARTIFACT" answers --out` wrote the questionnaire with each answer quoted under its question and the untrusted-input notice on top. Under Codex `auto` (workspace-write, no network) the command cannot reach the runner (`EPERM`) and the agent did not ask to escalate; it ran under `autoEdit`.
