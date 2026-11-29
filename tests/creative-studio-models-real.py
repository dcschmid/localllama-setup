#!/usr/bin/env python3
"""Real model comparison through a running studio and the real llama.cpp router.

    python3 tests/creative-studio-models-real.py --url http://127.0.0.1:8700 --tests A B C D E --out docs/results/model-comparison

For each stored English test brief (A to E) it starts one comparison over all five models in a chat of its own, waits until the
studio has run them one after the other, and writes the complete stored comparison (prompt, original texts, measurements, model
facts, automatic scores) to ``<out>/test-<letter>.json`` plus a Markdown table. Nothing is rated here; ratings are human.

It never loads a model itself: the studio's comparison worker does that, so this is also the test of load, unload and the switch.
"""
import argparse
import json
import sys
import time
import urllib.request
from pathlib import Path


def call(base, path, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + "/api" + path, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.load(response)


def table(found):
    rows = ["| Model | State | Words | Tokens | Tokens/s | Prompt ms | Load s | VRAM peak (server) | RAM peak (server RSS) | Lint overall |", "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for run in found["runs"]:
        m = run.get("metrics", {})
        lint = run["scores"]["auto"].get("human_writing_lint_overall", {}).get("score")
        rows.append(f"| {run['model']['name']} | {run['state']}{' (' + run['error'] + ')' if run['error'] else ''} | {run['words']} | {m.get('completion_tokens', '')} | "
                    f"{round(m['tokens_per_second'], 1) if m.get('tokens_per_second') else ''} | {round(m['prompt_processing_ms']) if m.get('prompt_processing_ms') else ''} | "
                    f"{m.get('load', {}).get('load_seconds', '')} | {m.get('peak_vram_llama_server_mib', '')} | {m.get('peak_ram_llama_server_rss_mib', '')} | {lint if lint is not None else ''} |")
    return "\n".join(rows)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8700")
    parser.add_argument("--tests", nargs="+", default=list("ABCDE"))
    parser.add_argument("--models", nargs="+", default=["hauhau", "gemory", "vain", "vesper", "orion"])
    parser.add_argument("--out", required=True)
    parser.add_argument("--wait", type=int, default=7200, help="seconds to wait per comparison")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    base = args.url.rstrip("/")
    registry = call(base, "/models")
    unusable = [m["id"] for m in registry["models"] if m["id"] in args.models and not m["usable"]]
    if unusable:
        print("not usable:", unusable, file=sys.stderr)
        return 2
    (out / "register.json").write_text(json.dumps(registry, indent=1, ensure_ascii=False))
    session = call(base, "/sessions", {"title": "Modellvergleich Test " + " ".join(args.tests) + " (automatischer Lauf " + time.strftime("%Y-%m-%d") + ")"})["id"]
    failures = 0
    for letter in args.tests:
        started = time.time()
        comparison = call(base, "/comparisons", {"session_id": session, "models": args.models, "test_id": letter})["comparison_id"]
        print(f"test {letter}: comparison {comparison}", flush=True)
        found = None
        while time.time() - started < args.wait:
            found = call(base, "/comparisons/" + comparison)
            if found["state"] in ("completed", "partial", "failed", "cancelled"):
                break
            time.sleep(20)
        if not found or found["state"] not in ("completed", "partial", "failed", "cancelled"):
            print(f"test {letter}: still running after {args.wait} s", file=sys.stderr)
            return 3
        found["wall_seconds"] = round(time.time() - started)
        (out / f"test-{letter}.json").write_text(json.dumps(found, indent=1, ensure_ascii=False))
        (out / f"test-{letter}.md").write_text(f"# Test {letter} ({found['test_version']})\n\nState: {found['state']}, wall time {found['wall_seconds']} s\n\n{table(found)}\n")
        print(f"test {letter}: {found['state']} in {found['wall_seconds']} s", flush=True)
        failures += sum(run["state"] != "completed" for run in found["runs"])
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
