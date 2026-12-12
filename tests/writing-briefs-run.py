#!/usr/bin/env python3
"""Run the versioned writing briefs A-E (libexec/creative_studio_models.py) against one model on a running router.

    python3 tests/writing-briefs-run.py --base http://127.0.0.1:8080 --model qwen4-unbound --out DIR [--tests ABCDE]

Same briefs and system prompt as the model comparison, one fresh request per brief (no earlier answer in the context).
The sampling is the one of the router preset for the model unless given otherwise, and is stored with every result.
Loops are checked with the Human Writing skill's repetition module; texts are stored unchanged.
"""
import argparse
import importlib.util
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_models as cm                         # noqa: E402

SAMPLING = {"temperature": 0.7, "top_p": 0.95, "top_k": 20, "min_p": 0.0, "repeat_penalty": 1.0, "seed": 20261129, "max_tokens": 8192}


def repetition(skills):
    path = Path(skills) / "human-writing/scripts/hw_repetition.py"
    if not path.is_file():
        return None
    sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location("hw_repetition", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules["hw_repetition"] = module
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:8080")
    parser.add_argument("--model", default="qwen4-unbound")
    parser.add_argument("--out", required=True)
    parser.add_argument("--tests", default="ABCDE")
    parser.add_argument("--skills", default=str(Path.home() / "dev/github/skillset"))
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    loops = repetition(args.skills)
    summary = []
    for test in cm.TESTS:
        if test["id"] not in args.tests:
            continue
        payload = cm.request_for(args.model, cm.SYSTEM, "", test["prompt"], SAMPLING)
        started = time.monotonic()
        result = cm.stream_chat(args.base, payload)
        seconds = time.monotonic() - started
        text = result["text"].strip()
        analysis = loops.analyse(text) if loops and text else None
        row = {"test": test["id"], "version": test["version"], "title": test["title"], "request": payload,
               "finish_reason": result["finish_reason"], "reasoning_chars": len(result["reasoning"]),
               "metrics": cm.metrics_from(result, seconds, None, {}, text), "auto": cm.auto_scores(text, args.skills, test["words"]),
               "repetition": None if analysis is None else {"collapse": analysis["collapse"], "reasons": analysis["reasons"]},
               "text": text}
        (out / f"test-{test['id']}.json").write_text(json.dumps(row, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
        (out / f"test-{test['id']}.md").write_text(f"# Test {test['id']}: {test['title']}\n\n{text}\n", encoding="utf-8")
        line = {"test": test["id"], "finish": row["finish_reason"], "words": row["metrics"]["words"], "target": test["words"],
                "tok_s": row["metrics"]["tokens_per_second"], "seconds": row["metrics"]["total_seconds"],
                "loop": bool(analysis and analysis["collapse"]), "lint": row["auto"].get("human_writing_lint_overall", {}).get("value")}
        summary.append(line)
        print(json.dumps(line), flush=True)
    (out / "summary.json").write_text(json.dumps({"model": args.model, "system": cm.SYSTEM, "sampling": SAMPLING, "runs": summary}, indent=1) + "\n",
                                      encoding="utf-8")


if __name__ == "__main__":
    main()
