# The automatic model (experimental)

With **Auto (experimental)** in the model picker, the funny server chooses the Claude model of each
turn: a light one for small changes, a middle one for ordinary work, the default one for hard work or
for a thread that is stuck. Design and limits: `openspec/changes/auto-model-routing/`.

A server offers it only once its admin installs the router's files. funny ships none of them: they
are about 430 MB, mostly the classifier and its runtime.

## Install

Both builds need a Linux or macOS machine like the server's; only Linux x64 has been tried.

1. **Switchyard** (NVIDIA, Apache-2.0), tested at commit `fab3787` (v0.5.0). Build its Node binding
   with the Rust toolchain its repository names:

   ```bash
   git clone https://github.com/NVIDIA-NeMo/Switchyard && cd Switchyard && git checkout fab3787
   cd bindings/typescript && npm install && npm run build:release   # leaves dist/switchyard.node
   ```

2. **The classifier** (`Bitropy/prompt-difficulty-router-small`, Apache-2.0). This downloads PyTorch
   and the model once, and writes an 8-bit ONNX copy:

   ```bash
   uv run scripts/model-router/export-classifier.py /tmp/classifier
   ```

3. **Put them in the server's data directory** (`<data dir>/model-router`, or
   `FUNNY_MODEL_ROUTER_DIR`):

   ```bash
   bun scripts/model-router/install.ts --switchyard <Switchyard>/bindings/typescript --classifier /tmp/classifier
   ```

   For an isolated instance, pass `--to ~/.funny-dev/<name>/model-router`.

Reload funny: the option is at the end of Claude's models. To remove it, delete the directory;
threads set to Auto then run on the default model.

## What it costs

Measured on one Linux x64 machine: about 280 MB of memory (490 MB for a moment while it loads), only
while Auto is used (the process stops after 10 minutes without a question), 0.6 s for the first
question and about 5 ms for the next ones. Nothing leaves the machine.

## What it did

Each message shows the model it ran on. The server logs `Automatic model chosen` (namespace
`model-router`) with the model, the reason, the difficulty and the time, and never the prompt; the
metrics are `model_router.choices` and `model_router.duration`. A runner that got no answer counts
`agent.auto_model.fallback`.
