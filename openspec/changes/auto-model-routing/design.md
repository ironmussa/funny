## Context

A Claude thread starts a process, or reuses its live one, at each turn, and the orchestrator already restarts and resumes the session when the model changed. So the model can be chosen per turn by resolving it just before the launch.

Switchyard is not published on npm; its Node binding builds from source (20 MB) and loads in Bun. It routes between two tiers, from a judge's answer and from signals of the last tool calls (failures, edits, tests).

## Goals / Non-Goals

**Goals:** choose in milliseconds, on the server's machine, and never stop or delay a start noticeably; move a stuck thread up; keep the provider's prompt cache; let the user see what was chosen.

**Non-Goals:** other providers, automations and factory steps, changing the default model, budgets, shipping the engine, deploying it.

## Decisions

### D1: The server decides, not the runner

Sandboxes are runners too: each would have to install and load the model. One process on the server serves them all. The question travels on the data channel, whose guards already check that the runner may act on the thread. _Rejected:_ a separate routing service, which would be one more thing to run and secure.

### D2: A child process, loaded on first use

Its memory (about 280 MB) exists only while Auto is used, and native code from two projects cannot crash the server. It starts at the first question, stops after 10 minutes without one, gets only `PATH` and `HOME`, and is not started again for a minute when it could not load. At most 32 questions wait.

### D3: Time limits

The server gives the engine 3 s, loading included, and answers the thread's previous model or the default one. The runner waits 5 s and then uses the default. An old server refuses the operation, which ends the same way.

### D4: `new_session`, not `user_turn`

Switchyard's `user_turn` trigger drops tool results from before the newest user message. A funny turn always starts with a user message, so failures would never count. Each question is therefore a new session with the last 20 tool calls in it.

### D5: A third level, from evidence of its own

The classifier scores ordinary work in few words ("arregla el login") as low as a typo, so a low score is not proof of a small task. `haiku-5.5` needs a score of at most 0.05, a short message and the words of a small change (English and Spanish). Everything else that is not hard runs on `sonnet-5.6`.

### D6: Up, never down

Another model starts without the prompt cache, so reading a long conversation again costs more than a cheaper turn saves. The engine is told when a thread is already on top (`pinned`), and the policy takes the higher of the two levels. A message that only says to go on ("sí, hazlo") keeps the model without a question.

### D7: The message is the record

The chosen model replaces `auto` on the user message that asked for it. That shows it to the user, and is where the next turn reads the previous level. No table was added. A turn that fell back to the default model on the server counts as that level afterwards.

### D8: One choice per turn

A steer, an approved tool call and the replay of a lost session keep the turn's model: they must not replace the live process. The runner keeps it in memory; after a restart it asks again.

### D9: `auto` is not in the registry

So no list offers it by accident, `providerModelProblem` refuses it for automations and factory steps, and `resolveModelId` throws before it could reach Claude. Only the thread schemas accept it.

### D10: Nothing heavy in git

`scripts/model-router/` exports the classifier and installs the files; `settings.getModelRouter` says whether they are there. See `docs/guides/auto-model.md`.

## Measurements

One Linux x64 machine, 23 sample tasks written for this change: small and ordinary ones score up to 0.35, hard ones from 0.74, so the cutoff is 0.5. One hard task in Spanish (a race condition between two services) scored 0.14 and would run on `sonnet-5.6`. First question 0.6 s, next ones about 5 ms.

## Risks / Trade-offs

- **The thresholds come from 23 sentences**, not from real use. The log `Automatic model chosen` is there to tune them.
- **Spanish scores lower than English** for the same difficulty; the classifier was not trained for it as far as we know. Moving up after failures is the safety net.
- **A change of model restarts the live process**, as when the user changes it by hand, so what the agent left running in the background inside that process ends.
- **All three models must run on the runner's Claude Code.** One that is too old fails the start with the usual message; Auto does not look for another model.
- **The licenses of Switchyard's Rust dependencies were not reviewed.** That must happen before funny distributes the binary.

## Open Questions

- Whether it saves money or time at the same quality: it needs real threads.
- How to distribute the files (release artifact, image layer) and which platforms; macOS, Windows and the desktop app's bundled server are untested or unsupported.
