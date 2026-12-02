# Proposal

## Why

A factory pull request is reviewed by people and by review bots on GitHub, but the factory
never reads what they write. A reviewer who asks for a change has to fix it by hand, take the
run over, or retry it, and a question on the pull request gets no answer. With the
`issue-to-pr` flow, which stops at an open pull request for a person to merge, that is the
whole review: nothing the reviewer writes reaches the agent that made the change.

## What Changes

- **Opt-in per factory.** A factory reads comments on its pull requests only after a member
  turns it on (Settings > Factory). Only comments written after that count.
- **Who counts.** A person with write access to the repository, or a bot the member lists.
  Anything else is ignored. So are the factory's own comments.
- **What is read.** Reviews with a body or with "Request changes", inline review comments, and
  comments in the pull request's conversation. The watcher records each new one on the run.
- **Comments hold the merge.** A run whose pull request has a comment the factory has not acted
  on does not merge. Its `merge` step parks it in `waiting_human` with the reason
  `pull request comments`.
- **A read-only triage reads them first.** For a run parked with its pull request open, a
  read-only agent reads the comments, the pull request and the run's contract, and answers for
  each comment one of:
  - `change`: the code must change;
  - `answer`: a question it can answer;
  - `decline`: a request that is wrong or out of scope, and why;
  - `clarify`: unclear, so it asks;
  - `no_action`: an acknowledgement or praise.

  The server posts the answers on GitHub from fixed templates, with the agent's text sanitized.

- **Changes go to the implementer.** The changes are sent to the run's implementing agent as a
  follow-up on its own thread, restated by triage and never as the comment's text. When that
  turn ends with a new commit, the run goes back in flight like a take-over: the proof, the
  checks, the factory's own review and, in a flow that merges, the merge run again on the new
  commit. Each comment it changed gets a reply naming the commit.
- **Limits.** At most three rounds of changes per run. After that, the factory replies that a
  person must take over, and the run stays in `waiting_human`.

The factory's own review verdict and a member's merge approval are not touched. A GitHub
review or approval never counts as either of them.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `issue-factory`: requirements added: "Pull request comments are read when the factory is
  opted in", "Comments hold the merge", "A read-only triage decides what each comment needs",
  and "Requested changes go to the implementer and the run goes on".
