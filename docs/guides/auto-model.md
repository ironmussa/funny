# The automatic model (experimental)

With **Auto > Experimental** in the model picker, funny judges how hard each message is and runs the
turn on the model you set for that level: light for small changes, normal for ordinary work, strong
for hard work or for a thread that is stuck. Design and limits: `openspec/changes/auto-model-routing/`.

## Who judges

Your runner asks your **utility model** (Settings > Models), or Claude Haiku 5.5 when you have not
chosen one, with your own account: the message's first and last 2,000 characters and nothing else of
the thread. There is nothing to install. On one machine it took 1 to 2.5 s, about $0.0002 a message.

- A utility model of Claude or of an LLM API (Ollama included) can judge. Another agent (Codex, pi, …)
  would take too long to start at every turn, and the message does not go to a model you did not choose.
- It is not asked when the message only says to go on ("yes, do it"), nor when the thread is already on
  the strong level, which it never leaves.
- After 3 s without an answer the server's own classifier judges, when its admin installed it (below).
  Without it, the thread keeps its level, and a new one gets the strong one.
- When at least 3 of the agent's last 5 tool calls failed, the next turn runs on the strong level,
  whatever the judge says.

The picker offers Auto when your runner has a model that can judge, or the server has the classifier.

## The local classifier (optional)

For who has no such model: it judges on the server, sends nothing out, and is much worse at hard work
told in plain words (see "How good it is"). funny does not ship its files: they are about 430 MB,
mostly the classifier and its runtime.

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

Reload funny. To remove it, delete the directory.

## The model of each level

**Settings > Models > Automatic model** has one row per level: a provider and one of its models. Each
user has their own; without changes they are Haiku 5.5, Sonnet 5.6 and funny's default model. A change
applies to the next turn.

- The judge only says how hard a turn is. It does not know or compare your models: a strong model on
  the light level is used for small changes.
- A provider that is not installed on the thread's runner, or cannot hold the thread's limits (its
  permission mode, denied tools, a read-only or sandbox thread), is skipped: the turn runs on the next
  level up that can, else the next one down.
- A provider that is installed but not signed in is not skipped: the turn fails with its message. The same goes for a model your account does not have
  (`gpt-5.6-sol`, Codex's default here, is refused with some ChatGPT accounts): pick another.
- When the provider changes between turns, the new agent starts a new session and gets the thread's
  history, as when you change it by hand.

## How good it is

On 160 invented messages, written and labelled by a Claude model that had not seen the rules:

| Judge            | small (40) | ordinary (60) | hard (60) |
| ---------------- | ---------- | ------------- | --------- |
| Claude Haiku 5.5 | 39         | 53            | 57        |
| Local classifier | 20         | 48            | 25        |

Haiku's three missed hard ones were answers over 3 s, with six questions at once. Invented messages
are not your work: the record below is there to measure it on real turns.

## What the local classifier costs

Measured on one Linux x64 machine: about 280 MB of memory (490 MB for a moment while it loads), only
while Auto is used (the process stops after 10 minutes without a question), 0.6 s for the first
question and about 5 ms for the next ones. Nothing leaves the machine.

## What it did

Each message shows the model it ran on. The server logs `Automatic model chosen` (namespace
`model-router`) with the provider, the model, the level, the reason, the difficulty and the time, and never the prompt; the
metrics are `model_router.choices` and `model_router.duration`. A runner that got no answer counts
`agent.auto_model.fallback`.

Each routed turn is a row of `auto_model_turns` in funny's database, without the prompt: who judged
(`judge_model`, `judge_version`), what they said (`judge_level`) and in how long, the thread's level
before, the level, provider and model it ran on, the reason, and when it ends its state, cost, tool
calls, failed tool calls and the result of its last `funny_run_checks`. Nothing learns from it yet. To see how each level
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

## Training a model of your own

```bash
bun scripts/model-router/export-training-data.ts --user <username> --out turns.jsonl
```

It writes one JSON line per ended turn of that user: the row above joined with its message, the
user's next message, and `userPickedNext`, the model they chose by hand right after it, if they did.
It reads the server's SQLite database (not PostgreSQL yet) and sends nothing anywhere. The file holds
the messages in clear: keep it out of git. Deleting a thread deletes its turns, so export before that.

- **Learn from how the turns went, not only from the judge.** A light turn whose checks failed, or
  after which the user picked a stronger model, was judged too low. Copying `judgeLevel` only gives a
  copy of the judge, and the terms of the provider that judged can forbid training on its answers:
  check them first.
- **The record shows one model per turn**, never what another one would have done. A strong turn that
  went well does not say that a cheaper model would have failed.
- `judgeVersion` says which instructions judged: do not mix versions without looking.
