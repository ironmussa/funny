# Design

## Context

The server decides whether a message may be sent and posts it to the receiver's runner as a
follow-up. The runner decides what it does there. The owner's own follow-ups already have the
three modes (`FollowUpMode`), but they go through `startAgent`, with the effort and permission mode
the browser sends. A thread message brings neither.

## Decisions

1. **Only a spawned pair may cut a turn.** The owner's "direct messages" setting lets a message in
   without holding it; it does not say another agent may stop the running work. The service asks
   `isSpawnPair` again, from the stored rows.
2. **A released message is a `queue` one.** A held message is sent minutes or hours later, when the
   turn its sender wanted to redirect is over. So the mode is not stored.
3. **A steer does not go through `startAgent`**, which changes the thread's status and run state
   before it knows whether the live process can take the prompt. `AgentOrchestrator.steerLiveTurn`
   gives the prompt to the process or answers why not (`no-live-turn`, `thinking`, `unsupported`),
   and then the message is queued. A steer never kills the process.
4. **The message is saved after the agent took it.** The other order would show a message that was
   not delivered. A failure to save is logged and does not fail the delivery, or it would be sent
   twice.
5. **`interrupt` replaces the process** (`replaceLive`) and resumes the session with the effort and
   permission mode of the live one. Background subagents of the turn end with it; commands of
   `funny_run_command` do not.
6. **A turn at `xhigh` / `max` is never cut, by `interrupt` either**
   (`followUpNeverCutsTurn`, with the live process's effort). The API can refuse the session
   afterwards, so the instruction would arrive to a broken thread. The sender is told.
7. **An idle agent that only waits for its background command starts a turn at once** for `steer`
   and `interrupt`; the command goes on. `queue` still waits for it.
8. **The chain depth of a redirected turn is the deeper of the two**, so two threads cannot redirect
   each other forever: the limit of 3 holds.
9. **The sender waits up to 8 s for the outcome**, below its runner's 15 s request timeout. After
   that the delivery goes on and the answer is "not confirmed", with how to check it.
10. **The cut turn's result is dropped in the Claude process.** After an interrupt the SDK sends a
    `result` with an error for the cut turn, then the new turn's `init`. The process swallows that
    result; if the interrupt fails or takes over 5 s, it is published as it came.

## Compatibility

- Old server, new runner: `mode` is an unknown field, the message is queued, and no `outcome` comes
  back: the tool says it is not confirmed.
- New server, old runner: `mode` in the body is ignored and the runner answers `queued` or not, which
  the server reads as `queued` / `started`. The sender is told the truth in both.

## Risks

- Codex and the ACP providers steer as the owner's steer does today; the cut turn's own result may
  show for a moment.
- The owner's `interrupt` on those providers only enqueues inside the process, while a thread's
  `interrupt` replaces the process. That difference is left as it is.
