#!/usr/bin/env python3
"""Measure server configurations of the 256K profile one after the other (own llama-server per row, port 8098).

    python3 tests/llama-tuning.py --server ~/.local/opt/llama.cpp/current/llama-server --model SHARD1.gguf --out FILE.json
                                  [--only NAME ...] [--corpus-tokens 16000]

Every row uses the same natural English prompt (repository documentation, so the PLE n-gram lookups are varied), no prompt
cache, 192 output tokens. The page cache of the PLE shard is dropped first, so SSD reads are visible. Needs a free GPU.
The run stops at the first NVIDIA driver message in the kernel log; GGML_* variables of the caller are recorded.
"""
import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
import importlib.util
spec = importlib.util.spec_from_file_location("resources", ROOT / "tests/llama-resources.py")
resources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(resources)

PORT = 8098
BASE = {"-c": 262144, "-n": 8192, "-fit": "off", "-np": 1, "-fa": "on", "-ctk": "q8_0", "-ctv": "q8_0",
        "-b": 2048, "-ub": 256, "-t": 12, "-tb": 12, "--device": "CUDA0", "--cpu-moe": None}
# Ordered by VRAM use. With q8_0 KV (3468 MiB at 262144) the compute buffer must stay under about 1.2 GiB, so ubatch > 256 and
# f16 KV are not tried: they would run the card out of memory, which the NVIDIA driver here handles badly (docs/QWEN4-UNBOUND.md).
ROWS = {
    "ub64": {"-ub": 64},
    "ub128": {"-ub": 128},
    "base-ub256": {},
    "ub256-t8": {"-t": 8, "-tb": 8},
    "ub256-t16": {"-t": 16, "-tb": 16},
    "ub256-t8-tb24": {"-t": 8, "-tb": 24},
    "ub256-lazy-off": {"--lazy-mode": "off"},
    "ub256-lazy-on": {"--lazy-mode": "on"},
    "ub128-ncmoe39": {"-ub": 128, "--cpu-moe": False, "--n-cpu-moe": 39},
    "ub128-moecache384": {"-ub": 128, "--moe-cache-mib": 384},
    "q4kv-ub512": {"-ub": 512, "-ctk": "q4_0", "-ctv": "q4_0"},
}


def corpus(base, want):
    parts, size = [], 0
    for path in sorted(list((ROOT / "docs").rglob("*.md")) + list(Path.home().glob("dev/github/skillset/skills/*/references/*.md"))):
        text = path.read_text(encoding="utf-8", errors="replace")
        parts.append(text)
        size += len(text)
        if size > want * 5:
            break
    tokens = http(base + "/tokenize", {"content": "\n\n".join(parts)})["tokens"][:want]
    return http(base + "/detokenize", {"tokens": tokens})["content"]


def http(url, payload=None, timeout=3600):
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(url, data, {"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


# Other GPU users make a run meaningless and, on this machine, risk the driver (docs/QWEN4-UNBOUND.md).
FOREIGN = {"blender", "llama-server", "sd-server", "python3", "Xvfb", "ollama", "comfyui", "node"}


def foreign_gpu_users():
    found = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit() or int(entry.name) == os.getpid():
            continue
        try:
            comm = (entry / "comm").read_text().strip()
            if comm in FOREIGN and any("/dev/nvidia" in str(link.readlink()) for link in (entry / "fd").iterdir()):
                found.append(f"{entry.name} {comm}")
        except OSError:
            continue
    return found


def drop_cache(model):
    for path in Path(model).parent.glob(Path(model).name.replace("00001-of", "00002-of")):
        with open(path, "rb") as handle:
            os.posix_fadvise(handle.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)


def run(server, model, flags, tokens, log):
    command = [server, "--port", str(PORT), "-m", model, "--offline", "--spec-type", "none"]
    for key, value in flags.items():
        if value is False:
            continue
        command += [key] if value is None else [key, str(value)]
    drop_cache(model)
    since = time.time()
    sampler = resources.Sampler(1.0)
    started = time.monotonic()
    base = f"http://127.0.0.1:{PORT}"
    with open(log, "w") as handle:
        process = subprocess.Popen(command, stdout=handle, stderr=handle)
        try:
            sampler.start()
            while True:
                if process.poll() is not None:
                    raise OSError("the server exited while loading")
                try:
                    http(base + "/health", timeout=2)
                    break
                except OSError:
                    time.sleep(.5)
            loaded = time.monotonic() - started
            text = corpus(base, tokens)
            row = {"ok": True, "load_seconds": round(loaded, 1)}
            for label, prompt in (("cold", text), ("second", "A different opening.\n" + text[len(text) // 2:] + text[:len(text) // 2])):
                answer = http(base + "/completion", {"prompt": prompt + "\n\nSummary of the above in plain English:\n", "n_predict": 192,
                                                     "temperature": 0, "cache_prompt": False, "ignore_eos": True})
                timings = answer["timings"]
                row[label] = {"prompt_tokens": timings["prompt_n"], "prompt_tps": round(timings["prompt_per_second"], 1),
                              "decode_tps": round(timings["predicted_per_second"], 2)}
        except (OSError, ValueError, KeyError) as exc:
            row = {"ok": False, "error": str(exc) + "\n" + Path(log).read_text(errors="replace")[-1200:]}
        finally:
            sampler.halt.set()
            sampler.join(timeout=10)
            process.terminate()
            try:
                process.wait(timeout=60)
            except subprocess.TimeoutExpired:
                process.kill()
    report = sampler.report(time.monotonic() - started)
    errors = resources.driver_errors(since)
    row.update({"peaks": report["peaks"], "min_available_mib": report["min_available_mib"], "ssd_read_mib": report["server_read_mib"],
                "driver_errors": len(errors), "driver_error_sample": errors[:3],
                "env": {key: value for key, value in os.environ.items() if key.startswith("GGML_")}})
    return row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--server", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--only", nargs="*")
    parser.add_argument("--corpus-tokens", type=int, default=16000)
    args = parser.parse_args()
    out = Path(args.out)
    results = json.loads(out.read_text()) if out.is_file() else {}
    for name, change in ROWS.items():
        if users := foreign_gpu_users():
            sys.exit("other processes use the NVIDIA GPU, not starting: " + ", ".join(users))
        if args.only and name not in args.only:
            continue
        flags = {**BASE, **change}
        row = run(args.server, args.model, flags, args.corpus_tokens, str(out) + f".{name}.log")
        row["flags"] = {k: v for k, v in change.items()}
        results[name] = row
        out.write_text(json.dumps(results, indent=1) + "\n")
        short = {k: row.get(k) for k in ("ok", "load_seconds", "cold", "second", "ssd_read_mib", "min_available_mib")}
        short["vram"] = row.get("peaks", {}).get("vram_mib")
        print(name, json.dumps(short), flush=True)
        if not row["ok"]:
            print(row["error"][-400:], flush=True)
        if row.get("driver_errors"):
            sys.exit("NVIDIA driver errors in the kernel log - stopped: " + row["driver_error_sample"][0])


if __name__ == "__main__":
    main()
