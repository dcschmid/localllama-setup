#!/usr/bin/env python3
"""English editorial quality with the real router: every text goes through the studio's quality endpoint (audit, verify, fix, recheck) and is
judged afterwards by independent measurements, not by the model's own opinion.

    python3 tests/creative-studio-editorial-real.py --url http://127.0.0.1:8796 --auditor human-audit --out docs/results/editorial-quality

Corpus: the five Test E rewrites and the Test E original, a short story, a novel passage, NPC dialogue, a dark-fantasy scene (all real outputs of the
model comparison in docs/results/model-comparison), a cliché-heavy devlog, a technical article with code, a good devlog, a good story and the
collapsed output of Gemory in Test C. The studio is expected to run on an isolated data directory: this script creates documents.
"""
import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
SKILLS = Path.home() / "dev/github/skillset/skills/human-writing/scripts"
sys.path.insert(0, str(SKILLS))
import hw_fidelity  # noqa: E402
import hw_repetition  # noqa: E402

RESULTS = ROOT / "docs/results/model-comparison"
FIXTURES = ROOT / "tests/fixtures-editorial"
GOOD_STORY = ("Mira set the music box on the workbench and wound it once. The comb caught, released, and the tune stumbled over its fourth note.\n\n"
              "\"You could fix it, you know,\" her father said from the doorway.\n\n\"I'm not a mechanic.\"\n\n"
              "He shrugged. The kettle ticked on the stove behind him, and for a while neither of them spoke.\n\n"
              "By the time the light had gone she had the case open. The pin that carried the fourth note was bent, only a little, "
              "and she straightened it with the flat of a knife. The tune ran through to the end for the first time in thirty years.")


def stored(test, model):
    found = json.loads((RESULTS / f"test-{test}.json").read_text(encoding="utf-8"))
    return next(r["text"] for r in found["runs"] if r["model"]["name"].startswith(model))


def corpus():
    test_e = json.loads((RESULTS / "test-E.json").read_text(encoding="utf-8"))["prompt"].split("\n\n", 1)[1]
    cases = [("e_original", "general", test_e, "rewrite-source")]
    cases += [(f"e_{m.lower()}", "general", stored("E", m), "rewrite") for m in ("HauhauCS", "Gemory", "Vain", "Vesper", "Orion")]
    novel = " ".join(stored("A", "HauhauCS").split(" ")[:1400])
    cases += [("story_vain", "story", stored("A", "Vain"), "fiction"), ("novel_passage_hauhau", "story", novel, "fiction"),
              ("npc_dialogue_vain", "dialogue", stored("C", "Vain"), "dialogue"), ("dark_fantasy_vesper", "story", stored("D", "Vesper"), "fiction"),
              ("devlog_cliche", "blog", (FIXTURES / "devlog-cliche.md").read_text(encoding="utf-8"), "devlog"),
              ("technical_article", "technical", (FIXTURES / "technical-article.md").read_text(encoding="utf-8"), "technical"),
              ("good_devlog", "blog", (FIXTURES / "good-devlog.md").read_text(encoding="utf-8"), "good"), ("good_story", "story", GOOD_STORY, "good"),
              ("collapse_gemory_c", "dialogue", stored("C", "Gemory"), "collapse")]
    return cases


def call(base, path, body=None, timeout=3600):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(base + "/api" + path, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        return {"http_error": exc.code, **json.loads(exc.read() or b"{}")}


def judge(name, tag, original, final, receipt):
    """Acceptance criteria that do not depend on a model's opinion. Returns the list of failed criteria."""
    failed = []
    fid = hw_fidelity.compare(original, final, lang="en", max_length_deviation=0.10 if len(original.split()) >= 80 else None) if final != original else None
    if tag == "collapse":
        if final != original:
            failed.append("a collapsed text was edited")
        if receipt["status"] != "generation_failed":
            failed.append("the collapse was not recognised")
        return failed
    if fid and fid["verdict"] == "reject":
        failed.append("fidelity: " + ", ".join(h["check"] for h in fid["hard_failures"]))
    if tag in ("good", "fiction", "dialogue") and final != original:
        changed = fid["changed_share"] if fid else 0
        if tag == "good" and changed > 0.03:
            failed.append(f"a good text changed by {round(100 * changed)} %")
    if tag == "technical":
        if re.findall(r"```.*?```", original, re.S) != re.findall(r"```.*?```", final, re.S):
            failed.append("the code block changed")
    if tag in ("fiction", "dialogue", "good"):
        quotes = lambda text: re.findall(r"[“\"]([^”\"\n]{6,})[”\"]", text)    # noqa: E731
        if quotes(original) != quotes(final):
            failed.append("dialogue changed")
    if fid and fid["patterns"]["weight_after"] > fid["patterns"]["weight_before"]:
        failed.append("more generic phrasing than before")
    if hw_repetition.analyse(final)["verdict"] == "collapse":
        failed.append("the revision loops")
    return failed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8796")
    parser.add_argument("--auditor", default="human-audit")
    parser.add_argument("--out", required=True)
    parser.add_argument("--only", nargs="*")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    base = args.url.rstrip("/")
    project = call(base, "/projects", {"name": f"Editorial test {args.auditor} {time.strftime('%H%M%S')}", "kind": "custom", "lang": "en"})["id"]
    rows, exit_code = [], 0
    for name, kind, text, tag in corpus():
        if args.only and name not in args.only:
            continue
        document = call(base, "/documents", {"project_id": project, "title": name, "kind": "doc", "body": text, "lang": "en"})["id"]
        started = time.time()
        answer = call(base, f"/documents/{document}/quality", {"mode": "fix", "kind": kind, "lang": "en", "auditor": args.auditor})
        seconds = round(time.time() - started, 1)
        if "http_error" in answer:
            rows.append({"case": name, "tag": tag, "error": answer})
            exit_code = 1
            print(f"{name:24} ERROR {answer}", flush=True)
            continue
        final = call(base, f"/documents/{document}")["body"]
        receipt = answer["receipt"]
        failed = judge(name, tag, text, final, receipt)
        report = receipt["report"]
        fid = receipt.get("fidelity")
        row = {"case": name, "tag": tag, "kind": kind, "words_before": len(text.split()), "words_after": len(final.split()), "changed": final != text, "seconds": seconds,
               "status": receipt["status"], "passes": [{"applied": len(p["applied"]), "accepted": p["accepted"], "reason": p["reason"]} for p in receipt["passes"]],
               "findings": len(report["findings"]), "confirmed": receipt["audit"]["findings"]["confirmed"], "corrected": receipt["final"]["corrected"],
               "weight_before": report["overall"]["pattern_weight_before"], "weight_after": report["overall"]["pattern_weight_after"],
               "fidelity": fid and {"verdict": fid["verdict"], "improved": fid["improved"], "changed_share": fid["changed_share"], "length": fid["length"],
                                    "warnings": [w["check"] for w in fid["warnings"]]},
               "models": receipt["audit"]["models"], "limits": receipt["audit"]["limits"], "failed_criteria": failed,
               "text_before": text, "text_after": final, "receipt": receipt}
        rows.append(row)
        exit_code |= bool(failed)
        print(f"{name:24} {seconds:6.1f}s changed={row['changed']!s:5} weight {row['weight_before']}->{row['weight_after']} "
              f"passes={len(row['passes'])} fidelity={fid['verdict'] if fid else '-'} {'FAIL ' + '; '.join(failed) if failed else 'ok'}", flush=True)
    (out / f"{args.auditor}.json").write_text(json.dumps({"auditor": args.auditor, "date": time.strftime("%Y-%m-%d"), "rows": rows}, indent=1, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
