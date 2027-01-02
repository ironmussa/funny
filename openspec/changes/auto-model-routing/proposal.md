## Why

Every thread runs on a model its user picked by hand. Most leave the default, so a typo costs as much as a redesign; others pick something cheap and a hard task fails. funny should choose per turn, quickly and without sending the prompt to another service.

An earlier version of this change described keyword rules in the runner. It was replaced before any code existed: rules alone judge too little of a task, and a runner (above all a sandbox) is the wrong place for a model of hundreds of MB.

## What Changes

- A new model value, **`auto`**, for Claude threads. It is experimental and opt-in; `DEFAULT_MODEL` does not change.
- **The server chooses.** At the start of each turn of such a thread the runner asks it (`data:route_model`, thread id and message). If the answer is late or fails, the runner uses the default model.
- **The engine** is NVIDIA Switchyard's `CompositeRouter` with a local classifier (`Bitropy/prompt-difficulty-router-small`, 8-bit ONNX) as its judge, in a child process that exists only while Auto is used.
- **Three levels**: `haiku-5.5`, `sonnet-5.6` and the default model. A thread moves up and never down.
- The chosen model is stored on the message and shown under it.
- The picker offers Auto only on a server where the router's files are installed. funny ships neither binaries nor models.

## Capabilities

### New Capabilities

- `model-routing`: per-turn choice of a Claude model behind the `auto` value.

## Impact

- **Server:** `services/model-router/` (engine, policy, history, service, worker), one data handler, `settings.getModelRouter`, a second file in the build.
- **Runner:** `agent-startup/auto-model.ts`, called by `agent-lifecycle.ts`.
- **Shared and protocol:** `AUTO_MODEL`, the operation `data:route_model` (protobuf field 131), `routedModel` in `thread:updated`.
- **Client:** the picker option and the live label.
- **No database change, no new dependency of the server.**
