## Why

Every thread runs on a model its user picked by hand. Most leave the default, so a typo costs as much as a redesign; others pick something cheap and a hard task fails. funny should choose per turn, quickly.

An earlier version of this change described keyword rules in the runner. It was replaced before any code existed: rules alone judge too little of a task, and a runner (above all a sandbox) is the wrong place for a model of hundreds of MB.

## What Changes

- A new model value, **`funny-auto`** ("Auto" in the picker), for a thread of any provider. It is experimental and opt-in; `DEFAULT_MODEL` does not change.
- **The server chooses the provider and the model.** At the start of each turn of such a thread the runner asks it (`data:route_model`: thread id, message, and the providers that can run the turn there). If the answer is late or fails, the runner uses the default model of the thread's provider.
- **The judge** is the user's utility model, Claude Haiku 5.5 by default, asked by the runner for one letter. Without an answer in 3 s the engine below judges, when installed.
- **The engine** is NVIDIA Switchyard's `CompositeRouter` with a local classifier (`Bitropy/prompt-difficulty-router-small`, 8-bit ONNX) as its judge, in a child process that exists only while Auto is used.
- **Three levels** (light, normal, strong). Each user sets the model of each one in Settings > Models, from any provider; the defaults are `haiku-5.5`, `sonnet-5.6` and the default model. A thread moves up and never down.
- **Every routed turn is recorded** (`auto_model_turns`): what was chosen and why, and how it ended (state, cost, tool calls, failed ones, last check). Nothing learns from it yet.
- The chosen model is stored on the message and shown under it.
- The picker offers Auto when the user's runner has a model that can judge, or the server has the engine's files. funny ships neither binaries nor models.

## Capabilities

### New Capabilities

- `model-routing`: per-turn choice of a provider and model behind the `funny-auto` value.

## Impact

- **Server:** `services/model-router/` (engine, policy, history, turn log, service, worker), one data handler, `settings.getModelRouter`, a second file in the build.
- **Runner:** `agent-startup/auto-model.ts`, `auto-model-judge.ts` and `runnable-providers.ts`, called by `agent-lifecycle.ts`.
- **Shared and protocol:** `AUTO_MODEL`, the operation `data:route_model` (protobuf field 131), `routedModel` in `thread:updated`.
- **Client:** the picker's Auto group, the levels in Settings > Models, the live label.
- **Database:** `user_profiles.auto_model_levels` and the table `auto_model_turns`. No new dependency of the server.
