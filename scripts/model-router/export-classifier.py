# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["torch", "transformers", "huggingface_hub", "onnx", "onnxruntime", "numpy"]
# ///
"""Exports the Auto model's difficulty classifier to 8-bit ONNX.

    uv run scripts/model-router/export-classifier.py <output directory>

Downloads Bitropy/prompt-difficulty-router-small (Apache-2.0) at a pinned
revision and writes model.onnx, tokenizer.json, calibration.json and the model's
LICENSE and NOTICE, which install.ts takes with --classifier.
"""
import shutil
import sys
import tempfile
from pathlib import Path

import torch
from huggingface_hub import hf_hub_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoModelForSequenceClassification

REPO, REVISION = "Bitropy/prompt-difficulty-router-small", "esc-4.3.0"


class Logits(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, input_ids, attention_mask):
        return self.model(input_ids=input_ids, attention_mask=attention_mask).logits


out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
# Eager attention: the exporter does not trace the optimized one.
model = AutoModelForSequenceClassification.from_pretrained(
    REPO, revision=REVISION, dtype=torch.float32, attn_implementation="eager"
).eval()
sample = torch.tensor([[2, 62033, 522, 821, 12070, 1]])
with tempfile.TemporaryDirectory() as work:
    full = Path(work) / "full.onnx"
    torch.onnx.export(
        Logits(model),
        (sample, torch.ones_like(sample)),
        str(full),
        input_names=["input_ids", "attention_mask"],
        output_names=["logits"],
        dynamic_axes={"input_ids": {1: "n"}, "attention_mask": {1: "n"}},
        opset_version=17,
        dynamo=False,
    )
    quantize_dynamic(str(full), str(out / "model.onnx"), weight_type=QuantType.QInt8)
for name in ("tokenizer.json", "calibration.json", "LICENSE", "NOTICE"):
    shutil.copyfile(hf_hub_download(REPO, name, revision=REVISION), out / name)
print(out)
