#!/usr/bin/env python3
"""Run the story quality gates with the real model on an existing story and write the evidence.

The gates run exactly as the production worker runs them (same prompts, schemas, verification), against the router
at 127.0.0.1:8080 and an empty temporary studio database. Nothing is written to the live studio.

    python3 tests/creative-studio-storyqa-real.py --mdx tests/fixtures-story/test2.mdx --plan plan.json \
        --knowledge folder-knowledge.txt --output docs/results/story-quality/test2
"""

import argparse
import json
import os
import re
import runpy
import sys
import tempfile
import time
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_production as production
import creative_studio_storyqa as qa


def chapters_of(text):
    """{number: (title, body)} of an MDX manuscript exported by the studio."""
    found = {}
    parts = re.split(r"(?m)^## (?:Kapitel|Chapter) (\d+)\s*$", text)
    for number, section in zip(parts[1::2], parts[2::2], strict=True):
        title = re.search(r"(?m)^### (.+)$", section)
        body = re.sub(r"(?m)^### .*$", "", section)
        body = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", body).strip()
        found[int(number)] = (title.group(1) if title else f"Chapter {number}", body)
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mdx", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--knowledge", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    plan = json.loads(args.plan.read_text(encoding="utf-8"))
    knowledge = args.knowledge.read_text(encoding="utf-8") if args.knowledge else ""
    story = chapters_of(args.mdx.read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {
            "XDG_DATA_HOME": home, "XDG_CONFIG_HOME": os.environ.get("XDG_CONFIG_HOME", str(Path.home() / ".config")),
            "XDG_STATE_HOME": home}):
        backend = runpy.run_path(str(ROOT / "libexec/llama-creative-studio"))["cmd_serve"].__globals__
        backend["migrate"]()
        worker = backend["production_worker"]
        racing = qa.racing_story(production.dump({key: plan[key] for key in production.PLAN}), *(b for _, b in story.values()))
        receipts, report, started = [], {"racing_story": racing, "chapters": {}}, time.time()
        for number, (title, body) in story.items():
            chapter = plan["chapters"][number - 1]
            canon = worker.canon(plan, chapter, receipts) + "\nFOLDER KNOWLEDGE (canonical reference)\n" + knowledge
            gate = worker.continuity_gate(plan, {**chapter, "number": number}, body, canon, racing)
            entry = {"findings": gate["findings"], "state": gate["state"], "races": gate["races"],
                     "championship": gate["championship"], "field": gate.get("field", [])}
            review = {"gate": {key: gate[key] for key in ("state", "races", "championship", "field") if key in gate},
                      "findings": list(gate["findings"])}
            if racing and number == len(story):
                verdict, extra = worker.racing_findings(plan, {**chapter, "number": number}, body, gate, receipts, knowledge)
                entry["racing"], entry["racing_findings"] = verdict, extra
                review["gate"]["racing"] = verdict
                review["findings"] += extra
            report["chapters"][number] = entry
            receipts.append({"number": number, "summary": "", "memory": [], "status": "approved", "review": review})
            print(f"chapter {number}: {len(gate['findings'])} findings, {len(gate['state'])} state, "
                  f"{sum(len(r['classification']) for r in gate['races'])} race entries", flush=True)
        docs = [{"story_number": n, "body": body} for n, (_, body) in story.items()]
        receipts_for_ending = [{**r, "summary": f"Chapter {r['number']}", "memory": []} for r in receipts]
        # The same path the production worker takes: one retry, then NOT CHECKED instead of a crash.
        holder = {}
        for _ in range(2):
            for key, produce in (("ending", lambda: worker.ending_gate(plan, docs, receipts_for_ending)),
                                 ("patterns", lambda: worker.pattern_gate(plan, docs))):
                if key not in holder:
                    worker.guarded(holder, key, produce)
        report["ending"], report["patterns"], report["gate_errors"] = holder["ending"], holder["patterns"], holder.get("gate_errors", {})
        report["seconds"] = round(time.time() - started)
    quality = qa.build_report(
        chapters=receipts, planned=len(story), gates=[r["review"]["gate"] for r in receipts], endings=report["ending"],
        patterns=report["patterns"], languages=None, racing=next((r["review"]["gate"].get("racing") for r in reversed(receipts)
                                                                if r["review"]["gate"].get("racing")), None),
        images=None, package=None, completed=False)
    report["quality_report"] = quality
    (args.output / "gates.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    lines = [f"# Quality gates on {args.mdx.name}", "", f"Overall: **{quality['overall']}** (language audit, illustrations and export were not part of this run)", ""]
    for check in quality["checks"]:
        lines.append(f"- **{check['label']}**: {check['status']} — {check['summary']}")
        for issue in check["issues"]:
            where = f"chapter {issue['chapter']}: " if issue.get("chapter") else ""
            lines.append(f"  - {where}{issue['reason']}" + (f"\n    > {issue['quote'][:240]}" if issue.get("quote") else ""))
    (args.output / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
