# Tasks

- [x] 1 Settings: `pr_comments_since` and `pr_comment_bots` on `factory_settings` (migration, schema, contract, settings port, settings UI and settings index).
- [x] 2 Table `factory_pr_comments` (migration, schema) and its repository with the state machine and compare-and-set writers.
- [x] 3 GitHub: list reviews, review comments and conversation comments of a pull request; a login's permission; reply to an inline comment; comment on the conversation (`@funny/core/github-app`, `FactoryPullRequests`).
- [x] 4 Recording: the watcher records new comments of runs with an open pull request (D3, D4) and drops the ones of finished runs.
- [x] 5 Merge gate: `merge` holds a run with pending comments (`pull request comments`).
- [x] 6 Comment triage role: subject, prompt, result schema, start and poll on the watcher's tick, replies (D5, D6).
- [x] 7 Changes: follow-up to the implementer, then reopen or fail on a later tick (D7), with limits (D8).
- [x] 8 Tests: `factory-pr-comments.test.ts` (who counts, triage, replies, changes, reopen, limits, store), the merge gate in `factory-action-provider.test.ts`, the setting in `factory-settings.test.ts`, the GitHub calls in `github-app-pull-request-comments.test.ts`.
- [x] 9 `openwiki/architecture/issue-factory.md` and `CLAUDE.md` factory notes.
