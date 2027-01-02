## Context

A thread starts a process, or reuses its live one, at each turn, and the orchestrator already restarts and resumes the session when the model changed. A change of provider already rebuilds the thread's history into the prompt. So both can be chosen per turn by resolving them before the session is looked at.

Switchyard is not published on npm; its Node binding builds from source (20 MB) and loads in Bun. It routes between two tiers, from a judge's answer and from signals of the last tool calls (failures, edits, tests).

## Goals / Non-Goals

**Goals:** choose well in about a second, and never stop a start because the router failed; move a stuck thread up; keep the provider's prompt cache; let the user see what was chosen.

**Non-Goals:** learning from the record, comparing models with each other, automations and factory steps, changing the default model, budgets, shipping the engine, deploying it.

## Decisions

### D1: The server decides, not the runner

Sandboxes are runners too: each would have to install and load the model. One process on the server serves them all. The question travels on the data channel, whose guards already check that the runner may act on the thread. _Rejected:_ a separate routing service, which would be one more thing to run and secure.

### D2: A child process, loaded on first use

Its memory (about 280 MB) exists only while Auto is used, and native code from two projects cannot crash the server. It starts at the first question, stops after 10 minutes without one, gets only `PATH` and `HOME`, and is not started again for a minute when it could not load. At most 32 questions wait.

### D3: Time limits

The runner gives its judge 3 s (D14), before it asks the server. The server gives the engine 3 s, loading included, and answers the thread's previous level, or the strongest one on a new thread. Its whole decision has 4 s: past that it refuses and writes no row, so the record never holds a choice the runner gave up on. The runner waits 5 s and then falls back by itself: the default model of the thread's provider when that provider can run the turn, else one that can (D12). An old server refuses the operation, which ends the same way.

### D4: `new_session`, not `user_turn`

Switchyard's `user_turn` trigger drops tool results from before the newest user message. A funny turn always starts with a user message, so failures would never count. Each question is therefore a new session with the last 20 tool calls in it.

### D5: A third level, from evidence of its own

The classifier scores ordinary work in few words ("arregla el login") as low as a typo, so a low score is not proof of a small task. The light level needs a score of at most 0.05, a short message and the words of a small change (English and Spanish). Everything else that is not hard is the middle level.

The same short messages hide hard work: "find the race condition" scores 0.02. So words that name a hard problem (a race, a leak, a failure nobody can explain, a change without downtime, a schema redesign) give the strong level whatever the score, unless the message is a small change. _Rejected:_ a lower cutoff: at 0.1 it finds more hard tasks and sends ordinary ones up too.

### D6: Up, never down

Another model starts without the prompt cache, so reading a long conversation again costs more than a cheaper turn saves. A thread already on top is not judged at all; otherwise the policy takes the higher of the two levels. A message that only says to go on ("sí, hazlo") keeps the model without a question.

### D7: One record per routed turn

The chosen model replaces the automatic one on the user message, which shows it to the user. The level is in `auto_model_turns`, because the same model can be set for two levels: the next turn reads it there, unless the user picked a model by hand since (then that model's level counts). The row also gets how the turn ended, when the runner reports the thread's end: state, cost of the turn, tool calls, failed ones, and the last `funny_run_checks` result. It never holds the prompt. Its states are `running`, then one of `completed`, `failed`, `stopped`, `interrupted` or `replaced` (another turn started first), each written only from `running`. Deleting a thread deletes its rows.

### D8: One choice per turn

A steer, an approved tool call and the replay of a lost session keep the turn's provider and model: they must not replace the live process. The runner keeps them in memory; after a restart it asks with `sameTurn` and the server answers the recorded ones, without a new row.

### D9: `funny-auto` is not in the registry

So no list offers it by accident, `providerModelProblem` refuses it for automations and factory steps, and `resolveModelId` throws before it could reach Claude. Only the thread schemas accept it. The name is funny's own because a provider's catalog can have a model called `auto`.

### D10: Nothing heavy in git

`scripts/model-router/` exports the classifier and installs the files; `settings.getModelRouter` says whether they are there. See `docs/guides/auto-model.md`.

### D11: The router says how hard, the user says which model

The classifier knows nothing of models, only of difficulty. Each user maps the three levels to models of any provider (`autoModelLevels` of the profile, read at each turn). _Considered:_ routers trained on comparisons between models (michaelneale/llm-router, NVIDIA's `prefill` checkpoint). They know a fixed list of models, so a new one needs new data; D7's record is the first step to have our own.

### D12: Only a provider that holds the thread's limits

The runner sends the providers that are installed and can run this turn under the thread's permission mode, denied tools, tool policy, read-only or sandbox limits (`runnable-providers.ts`, from the same checks a start makes). A change of provider never loosens what the user set: `auto` mode stays on Claude, `plan` on Claude or Codex, `ask` and `confirmEdit` on Claude or pi. A level whose provider is not among them gives way to the next one up, then down, then to a provider's default model. The runner checks the answer, and its own fallback, against the same list. When no installed provider holds the limits the start fails and says so: running the turn without them would be worse than not running it. A message that is a native command of the thread's provider (`/compact`) stays on that provider, and is refused when that one cannot hold the limits: another would drop the session the command is about.

### D13: The thread's provider is the one of its last turn

`threads.provider` follows the choice, so everything that reads it (the live process, slash commands, the context ring) stays right. A request's own provider is ignored while the model is the automatic one: it can be an older turn's. Another provider means a new session with the history rebuilt; the same one keeps its session.

### D14: A small model judges, the classifier is the way out

The local classifier hears the words of a message, not the problem: on 80 unseen messages it found 10 of 30 hard ones, even with the words of D5. Claude Haiku 5.5, asked for one letter with a short rubric, found all 30. So the runner asks it, and sends its verdict (level, model, rubric version, time) in `data:route_model`. The server still decides: never down, up when stuck, and the record.

- **On the runner, not the server:** the user's Claude login is there, and the server has none to use.
- **On the user's utility model** through `runUtilityGeneration`, like titles and commit messages, which already send it the first message. Without a choice it is Haiku 5.5 by name: the `haiku` alias of the other texts is an older one that was not measured. Codex and the other agents start too slowly to ask at each turn, and their users get the classifier, not another provider.
- **A process per question.** Keeping Claude Code started saved under 0.2 s of about 1.3 and costs 140 MB. _Rejected._
- **3 s.** With six questions at once the median was 1.9 s and the slowest 2.9 s; 2 s would have lost over a third of the answers. A lost one costs a strong turn, not a wrong one.
- **Stuck is the server's own rule now** (3 of the last 5 tool calls failed), since the engine's signals are not there without it.
- **The level comes back to the runner**, which does not ask again about a thread on the strongest one. After a restart it asks once more, and the server ignores it.
- **Old and new together:** an old runner sends no verdict and the server does as before; an old server ignores the field; a verdict the server does not understand counts as none.

### D15: What a model of our own would need

The row of a turn keeps who judged, with which instructions, what they said before the thread's history counted, and the level before. With the message (`message_id`), the outcome of D7 and the user's next message, `scripts/model-router/export-training-data.ts` writes one line per turn. The user's own correction (another model picked by hand right after) is read from the messages, not stored twice. Not recorded because it cannot be known: what another model would have done.

## Measurements

One Linux x64 machine, 23 sample tasks written for this change: small and ordinary ones score up to 0.35, hard ones from 0.74, so the cutoff is 0.5. One hard task in Spanish (a race condition between two services) scored 0.14: the words of D5 take it to the strong level. First question 0.6 s, next ones about 5 ms.

## Risks / Trade-offs

- **Each judged message goes to the model that judges**, and waits for it 1 to 2.5 s. Its cost is not in the thread's.
- **The judge was measured on messages a Claude model wrote and labelled**, which may suit a Claude judge.
- **With the classifier, hard work told in plain words stays on the middle level.** On 80 invented tasks written by an agent that had not seen the rules, the strong level got 15 of 30 hard ones (13 without the rules) and 5 of 50 others. A user who knows a task is hard should choose the model.
- **The thresholds come from invented sentences**, not from real use. `auto_model_turns` is there to tune them.
- **Spanish scores lower than English** for the same difficulty; the classifier was not trained for it as far as we know. Moving up after failures is the safety net.
- **A change of model restarts the live process**, as when the user changes it by hand, so what the agent left running in the background inside that process ends.
- **Changing provider costs more than changing model**: the new one reads the whole history again, and what only the old session knew (its tool results beyond what funny stores) is gone.
- **Installed is not signed in.** The runner cannot tell for every provider, so a level set to one without a login fails its turn with that provider's message; Auto does not try another.
- **A finished turn is not a right answer.** The record says that it ended and what its checks said, not that the user was happy.
- **Distributing the files needs their notices.** The declared licenses of Switchyard's 245 Rust crates and of the 18 npm packages are all permissive (no GPL or MPL), and the classifier is Apache-2.0. Before funny distributes them it must ship those license texts, and someone must check the terms of Gemma 2's tokenizer, which the classifier's derives from, and of the Microsoft DLLs in ONNX Runtime for Windows.

## Open Questions

- Whether it saves money or time at the same quality: it needs real threads.
- How to distribute the files (release artifact, image layer) and which platforms; macOS, Windows and the desktop app's bundled server are untested or unsupported.
