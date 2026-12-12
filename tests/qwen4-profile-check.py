#!/usr/bin/env python3
"""Validate the installed single-model profile without touching the router.

The installed preset file must hold exactly one model preset (Qwen4 Unbound) with
262144 context, 8192 output tokens, one slot, fit=off and speculative decoding off,
all role names must be its aliases, and both GGUF shards must match the SHA-256
pinned in packages/models.tsv. Exit 0 = PASS.
"""

import configparser
import hashlib
import json
import sys
from pathlib import Path

HOME = Path.home()
REPO = Path(__file__).resolve().parents[1]
INI = HOME / ".config/llama.cpp/models.ini"
TSV = REPO / "packages/models.tsv"
MODELS = HOME / "models/gguf"
ROLES = ("research-code", "research", "deep-research", "story", "creative-writing",
         "human-writing", "human-rewrite", "human-audit")


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 22), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    failures: list[str] = []
    parser = configparser.ConfigParser()
    # the router preset carries a bare "version = 1" header before the first
    # section; configparser needs every key inside a section
    parser.read_string("[__header__]\n" + INI.read_text())
    presets = [name for name in parser.sections() if name not in ("*", "__header__")]
    if presets != ["qwen4-unbound"]:
        failures.append(f"exactly one preset qwen4-unbound expected, got {presets}")
    else:
        row = {**parser["*"], **parser["qwen4-unbound"]}
        for key, want in (("ctx-size", "262144"), ("n-predict", "8192"), ("parallel", "1"),
                          ("fit", "off"), ("spec-type", "none")):
            if row.get(key) != want:
                failures.append(f"{key} = {row.get(key)!r}, want {want}")
        aliases = {name.strip() for name in row.get("alias", "").split(",")}
        failures += [f"role alias missing: {name}" for name in ROLES if name not in aliases]

    pinned = {cols[0]: cols[4] for cols in (line.split("\t") for line in TSV.read_text().splitlines()[1:]) if len(cols) > 4}
    if len(pinned) != 2:
        failures.append(f"models.tsv must pin both shards, got {sorted(pinned)}")
    for name, want in pinned.items():
        path = MODELS / name
        if not path.is_file():
            failures.append(f"missing: {path}")
        elif sha256(path) != want:
            failures.append(f"SHA-256 mismatch: {path}")

    print(json.dumps({"pass": not failures, "failures": failures}, indent=2))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
