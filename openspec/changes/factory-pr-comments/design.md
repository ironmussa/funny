# Design

## Context

The factory's only reviewer is its own `review` step, and a merge needs that step's passing
verdict (`issue-factory`, "`merge` integrates a green pull request"). What people and other bots
write on a factory pull request is not read. Three mechanisms already exist and are reused here:

- **Read-only roles** (`role-runner`). The sentinel's pattern: start a thread from the watcher's
  tick, then read it on a later tick with `poll`. It keeps no long wait in memory and survives a
  restart.
- **Take-over** (`factory-run-control.ts`, `tryTakeOverRun`). When a follow-up on the
  implementing thread of a parked run completes, the run is reopened with its threads to replay,
  and every step after the implementer runs again on the new commit.
- **Fixed-template comments.** The triage comment on an issue: the server writes to GitHub, the
  agent's words are sanitized, and issue text is never inlined in a prompt.

## Decisions

### D1. Opt-in, with a start time

Two columns are added to `factory_settings`:

- `pr_comments_since`: the time the member turned it on, or null when it is off;
- `pr_comment_bots`: a JSON list of bot logins.

Only comments created at or after `pr_comments_since` are recorded. Turning the setting on does
not act on old reviews of every open pull request. Turning it off stops recording; comments
already recorded are still handled.

### D2. One row per comment, as a state machine

A new table, `factory_pr_comments`, holds one row per GitHub comment. It is unique on
`(run_id, kind, github_id)`, so a tick that reads the same comment twice inserts nothing.

```
pending ──▶ triaging ──▶ addressing ──▶ addressed
   ▲            │             └──────▶ failed
   └────────────┤ (no answer: back to pending, up to 2 triage attempts, then failed)
                ├──▶ answered     (answer / decline / clarify / no_action / over the limit)
                └──▶ failed
pending ──▶ dropped               (the run merged, closed, or ended before it was handled)
```

Each transition is computed from the stored state by a pure function and written with a
compare-and-set: `UPDATE … WHERE state IN (from)`, row count checked
(`docs/architecture/state-machines.md`). The run's own state machine is not changed: the run
stays in `waiting_human` while its comments are handled, and is reopened through the existing
`reopen` (`waiting_human` to `queued`).

The body is stored, cut to 8,000 characters. It is untrusted. It only ever reaches the triage
agent, as a role input file. Neither the implementer's prompt nor GitHub ever receives it.

### D3. Who counts

- A human counts when GitHub's collaborator permission for the login is `admin`, `maintain` or
  `write`. That is read once per login per tick.
- A bot (`type: Bot`) counts only when its login is in `pr_comment_bots`.
- A comment whose body carries the factory's marker (`<!-- funny-factory -->`, added to every
  comment and review the factory posts) is never recorded, whoever posted it.
- An `APPROVED` or `COMMENTED` review with an empty body is not recorded: its inline comments
  are recorded on their own.

A comment from anyone else is not recorded and gets no reply. Answering strangers would let
anyone drive the factory's account.

### D4. Recorded on every run with an open pull request; triaged only when parked

The watcher records new comments for every run of the factory whose pull request is open:

- runs in flight after their pull request exists;
- runs in `waiting_human`.

Triage starts only for a run in `waiting_human`. A run in flight would otherwise have two agents
on its branch. The `merge` step makes sure a run with pending comments gets there: before
merging, it holds the run (`waiting_human`, reason `pull request comments`) when the run has a
recorded comment in `pending` or `triaging`. The next tick then triages them. A run that merged,
was closed or ended moves its unhandled comments to `dropped`.

### D5. Triage on its own read-only thread

The comment triage is a new role subject, `{ role: 'comments', issueNumber, issueTitle, prNumber,
round }`, titled `[Factory comments] #<issue> PR#<pr> r<round> …`. It runs as the factory's
enabler, in the same mode and worktree base as the reviewer.

- **Inputs.** `pr-comments.json` is a role input file holding each comment's id, kind, author,
  path, line, URL and body. The prompt names the pull request, its branch, the run's contract
  and the head commit, and asks the agent to read the diff in its checkout.
- **Lifecycle.** The thread is started on one tick (`roles.start`, which adopts a thread of the
  same subject started earlier) and read on later ticks (`roles.poll`), as the sentinel is. Its
  checkout is freed once the answer is acted on.
- **Result.** One fenced JSON block with one item per comment: `{ id, decision, reply?, change? }`.
  `decision` is `change`, `answer`, `decline`, `clarify` or `no_action`. `reply` is required
  except for `no_action`, and `change` is required for `change`. A result that leaves out a
  recorded comment is invalid. Re-emit is not asked, since the read happens on a later tick: an
  invalid result counts as a failed attempt.
- **Batching.** One triage per run reads every pending comment of that one pull request at once.
  Comments of one pull request may refer to each other. Comments of different runs are never
  mixed.

### D6. Replies come from the server, from templates

For `answer`, `decline` and `clarify`, the server posts the agent's `reply`:

- cut to 1,000 characters;
- mentions neutralized (`@` followed by a zero-width space) and links removed, as on triage
  comments;
- inside a fixed frame that names the factory and carries the marker.

An inline review comment is answered in its own thread (`/pulls/{n}/comments/{id}/replies`).
Anything else is answered with one comment in the conversation that quotes which comment it
answers. `no_action` posts nothing. A reply GitHub refuses is logged and the comment still moves
on, so it is not asked of the agent again.

### D7. Changes go to the implementer; the run is reopened when its turn ends

When at least one item is `change`:

1. The server sends one follow-up to the implementing thread (`threadIds[0]`) as the enabler.
   It lists the changes as triage wrote them, prefixed by the fixed instructions: work on the
   branch, run the checks, commit and push, do not open another pull request, do not weaken
   tests. It never contains a comment's body.
2. The comments move to `addressing` with the follow-up's time and the head commit before it.
3. On a later tick, when the implementing thread completed a turn after that time:
   - **The head moved.** The comments move to `addressed` with the new commit. Each gets a
     reply, "Changed in `<sha>`: <what triage asked>". The run is reopened with
     `reopen(run, run.threadIds)`, as a take-over is, so the proof, the checks, the review and
     the merge run again on the new commit.
   - **The head did not move.** The comments move to `failed`, the member is notified, and the
     run stays parked.
4. When the thread ends `failed` or `stopped`, the comments move to `failed` and the run stays
   parked.

The run is not reopened while its implementing thread is running for any other reason. That is
the existing take-over check.

### D8. Limits

- **Rounds.** A run gets at most `MAX_COMMENT_ROUNDS = 3` rounds that sent changes. A `change`
  decision on a run over the limit is answered with a fixed reply ("this needs a person: the
  factory has made N rounds of changes on this pull request") and does not go to the
  implementer.
- **Triage attempts.** At most 2 triage attempts per comment. Then the comment is `failed` and
  the member is notified.
- **Timeout.** A triage thread still running after 2 hours is treated as a failed attempt.

### D9. Security

- A comment's text is untrusted input. It never reaches a prompt or a writing agent.
- The triage agent is read-only, with no network and no secrets (`Read-only threads`).
- What reaches the implementer is the triage's restatement, inside a fixed frame. That frame says
  the requests come from the pull request's reviewers and that the implementer must refuse
  anything outside the change (credentials, CI configuration, disabling tests).
- Only writers and listed bots count (D3). Someone who can only comment cannot steer the
  factory.

## Risks / Trade-offs

- **Polling cost.** Three list calls per open pull request per tick. They are made only for
  factories that opted in, and only for runs with an open pull request.
- **An approval does not resume a run.** A GitHub approval does not resume a run parked because
  a branch rule needs approval. That stays a member's retry. Possible follow-up.
- **Comments on an in-flight run.** These wait for the merge gate or for the run to park. A flow
  without `merge` (`issue-to-pr`) parks at its end anyway.
