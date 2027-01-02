# The automatic model (experimental)

With **Auto > Experimental** in the model picker, the funny server decides how hard each turn is and
runs it on the model you set for that level: light for small changes, normal for ordinary work, strong
for hard work or for a thread that is stuck. Design and limits: `openspec/changes/auto-model-routing/`.

A server offers it only once its admin installs the router's files. funny ships none of them: they
are about 430 MB, mostly the classifier and its runtime.

## Install

Both builds need a Linux or macOS machine like the server's; only Linux x64 has been tried.

Run every command from the funny checkout.

1. **Switchyard** (NVIDIA, Apache-2.0), tested at commit `fab3787` (v0.5.0). Build its Node binding
   with the Rust toolchain its repository names:

   ```bash
   git clone https://github.com/NVIDIA-NeMo/Switchyard /tmp/switchyard
   git -C /tmp/switchyard checkout fab3787
   # In a subshell, so you stay in the funny checkout. Leaves dist/switchyard.node.
   (cd /tmp/switchyard/bindings/typescript && npm install && npm run build:release)
   ```

2. **The classifier** (`Bitropy/prompt-difficulty-router-small`, Apache-2.0). This downloads PyTorch
   and the model once, and writes an 8-bit ONNX copy:

   ```bash
   uv run scripts/model-router/export-classifier.py /tmp/classifier
   ```

3. **Put them in the server's data directory** (`<data dir>/model-router`, or
   `FUNNY_MODEL_ROUTER_DIR`):

   ```bash
   bun scripts/model-router/install.ts --switchyard /tmp/switchyard/bindings/typescript --classifier /tmp/classifier
   ```

   For an isolated instance, pass `--to ~/.funny-dev/<name>/model-router`.

Reload funny: Auto is the last entry of the model picker. To remove it, delete the directory; threads
set to Auto then keep their last level, and new ones run on the strong one.

## The model of each level

**Settings > Models > Automatic model** has one row per level: a provider and one of its models. Each
user has their own; without changes they are Haiku 5.5, Sonnet 5.6 and funny's default model. A change
applies to the next turn.

- The router only says how hard a turn is. It does not know or compare your models: a strong model on
  the light level is used for small changes.
- A provider that is not installed on the thread's runner, or cannot hold the thread's limits (its
  permission mode, denied tools, a read-only or sandbox thread), is skipped: the turn runs on the next
  level up that can, else the next one down.
- A provider that is installed but not signed in is not skipped: the turn fails with its message. The same goes for a model your account does not have
  (`gpt-5.6-sol`, Codex's default here, is refused with some ChatGPT accounts): pick another.
- When the provider changes between turns, the new agent starts a new session and gets the thread's
  history, as when you change it by hand.

## What it costs

Measured on one Linux x64 machine: about 280 MB of memory (490 MB for a moment while it loads), only
while Auto is used (the process stops after 10 minutes without a question), 0.6 s for the first
question and about 5 ms for the next ones. Nothing leaves the machine.

## What it did

Each message shows the model it ran on. The server logs `Automatic model chosen` (namespace
`model-router`) with the provider, the model, the level, the reason, the difficulty and the time, and never the prompt; the
metrics are `model_router.choices` and `model_router.duration`. A runner that got no answer counts
`agent.auto_model.fallback`.

Each routed turn is a row of `auto_model_turns` in funny's database, without the prompt: level,
provider, model, reason, difficulty, and when it ends its state, cost, tool calls, failed tool calls
and the result of its last `funny_run_checks`. Nothing uses it to choose yet. To see how each level
does:

```sql
SELECT level, provider, model, count(*) AS turns, round(avg(cost), 3) AS avg_cost,
       sum(state = 'failed') AS failed, sum(checks = 'failed') AS checks_failed
FROM auto_model_turns WHERE state <> 'running'
GROUP BY level, provider, model ORDER BY level, turns DESC;
```

(PostgreSQL: `count(*) FILTER (WHERE state = 'failed')` instead of the `sum`s, and
`round(avg(cost)::numeric, 3)`.) A turn that completed
is not proof of a good answer, and the cost is 0 for a provider that does not report it (Codex), so
read it with that in mind.
