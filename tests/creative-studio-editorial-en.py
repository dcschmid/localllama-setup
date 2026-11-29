#!/usr/bin/env python3
"""English editorial quality: collapse protection, revision fidelity, variant consistency, the report and the guarantee that good text stays.

The language model is scripted like in creative-studio-quality.py; the skill's rules, repetition and fidelity checks, the patch contract and the
receipt are real. Texts of the real comparison run (docs/results/model-comparison) serve as fixtures where they exist."""
import json
import runpy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
base = runpy.run_path(str(ROOT / "tests/creative-studio-quality.py"))
Editor, run, TOOLS, quality = base["Editor"], base["run"], base["TOOLS"], base["quality"]
RESULTS = ROOT / "docs/results/model-comparison"

TEST_E = ("In today's fast-paced digital world, it is important to note that remote work has fundamentally transformed the way we live and work. "
          "Furthermore, a rich tapestry of tools and technologies has emerged, unlocking unprecedented potential for teams around the globe. "
          "It is not just a trend, it is a paradigm shift. Companies that leverage these cutting-edge solutions can seamlessly foster collaboration, "
          "streamline workflows and drive meaningful engagement. However, it is crucial to remember that remote work also presents challenges. "
          "Employees may feel isolated, and managers must navigate the complexities of maintaining culture across distances. "
          "In conclusion, by embracing flexibility and investing in the right strategies, organizations can thrive in this ever-evolving landscape "
          "and delve into a brighter future of work.")
OPENER = "In today's fast-paced digital world, it is important to note that remote work has fundamentally transformed the way we live and work."
STORY = ("Mira set the music box on the workbench and wound it once. The comb caught, released, and the tune stumbled over its fourth note.\n\n"
         "\"You could fix it, you know,\" her father said from the doorway.\n\n\"I'm not a mechanic.\"\n\n"
         "He shrugged. The kettle ticked on the stove behind him, and for a while neither of them spoke.\n\n"
         "By the time the light had gone she had the case open. The pin that carried the fourth note was bent, only a little, "
         "and she straightened it with the flat of a knife. The tune ran through to the end for the first time in thirty years.")


def stored(test, model):
    path = RESULTS / f"test-{test}.json"
    if not path.exists():
        raise unittest.SkipTest("the comparison results are not in this checkout")
    found = json.loads(path.read_text(encoding="utf-8"))
    return next(r["text"] for r in found["runs"] if r["model"]["name"].startswith(model))


class Collapse(unittest.TestCase):
    def test_a_collapsed_generation_is_not_edited_and_costs_no_model_call(self):
        text = stored("C", "Gemory")
        editor = Editor()
        result = run(text, "en", "dialogue", editor)
        self.assertEqual(result["text"], text)                                   # the original output stays exactly as it was
        self.assertEqual(editor.calls, [])                                       # no resources spent on a loop
        receipt = result["receipt"]
        self.assertEqual(receipt["status"], "generation_failed")
        self.assertTrue(receipt["generation"]["collapse"])
        self.assertIn("same line", " ".join(receipt["generation"]["reasons"]))
        self.assertGreater(receipt["generation"]["clean_prefix_words"], 300)     # the usable beginning is measured
        self.assertEqual(receipt["report"]["dimensions"]["repetition"]["score"], 0)
        self.assertIn("generation_collapse", receipt["audit"]["limits"])

    def test_the_other_four_models_of_the_same_task_are_not_collapsed(self):
        for model in ("HauhauCS", "Vain", "Vesper", "Orion"):
            self.assertNotEqual(TOOLS.repetition.analyse(stored("C", model))["verdict"], "collapse", model)


class Revision(unittest.TestCase):
    def test_test_e_original_is_audited_and_the_filler_opener_is_removed_without_losing_facts(self):
        rest = TEST_E.replace(OPENER + " ", "")
        defects = [("In today's fast-paced digital world", "", "Filler opener: announces the sentence instead of saying it.", "repetition", "rewrite")]
        editor = Editor(defects, fixes={"In today's fast-paced digital world": (OPENER + " ", "Remote work has changed how we live and work. ")})
        result = run(TEST_E, "en", "general", editor)
        report = result["receipt"]["report"]
        self.assertEqual(result["receipt"]["status"], "completed")
        self.assertNotIn("In today's fast-paced", result["text"])
        self.assertIn("rich tapestry", result["text"])                          # only what was confirmed and fixable is touched; the rest is reported
        self.assertIn("paradigm shift", result["text"])
        self.assertEqual(result["receipt"]["fidelity"]["verdict"], "accept")
        self.assertTrue(result["receipt"]["fidelity"]["improved"])
        self.assertLess(report["overall"]["rule_density_before"], 40)           # the original reads as generic ...
        self.assertLess(report["overall"]["pattern_weight_after"], report["overall"]["pattern_weight_before"])   # fewer clichés in absolute terms
        self.assertGreaterEqual(len(report["findings"]), 5)                      # ... and the clichés that remain are listed, not hidden
        sample = next(f for f in report["findings"] if f["status"] == "confirmed")
        for key in ("quote", "problem", "reason", "severity", "suggestion"):
            self.assertIn(key, sample)
        self.assertEqual(rest.count("Furthermore"), 1)

    def test_the_strict_article_contract_refuses_to_rewrite_claims(self):
        editor = Editor([("In today's fast-paced digital world", "", "Filler opener.", "repetition", "rewrite")],
                        fixes={"In today's fast-paced digital world": (OPENER + " ", "Remote work has changed how we live and work. ")})
        result = run(TEST_E, "en", "essay", editor)
        self.assertEqual(result["text"], TEST_E)                                  # a factual text keeps every claim; the finding stays reported
        self.assertTrue(any(f["quote"].startswith("In today's") and not f["fixed"] for f in result["receipt"]["report"]["findings"]))

    def test_a_revision_that_adds_a_number_is_rejected_and_the_original_is_kept(self):
        defects = [("In today's fast-paced digital world", "", "Filler opener.", "repetition", "rewrite")]
        editor = Editor(defects, fixes={"In today's fast-paced digital world": (OPENER + " ", "Since 2020, remote work has changed how we live and work. ")})
        result = run(TEST_E, "en", "general", editor)
        self.assertEqual(result["text"], TEST_E)
        self.assertFalse(result["receipt"]["passes"][0]["accepted"])
        self.assertIsNone(result["receipt"]["fidelity"])

    def test_at_most_two_revision_passes_run(self):
        editor = Editor([("In today's fast-paced digital world", "", "Filler opener.", "repetition", "rewrite")],
                        fixes={"In today's fast-paced digital world": (OPENER + " ", "")})
        result = run(TEST_E, "en", "general", editor)
        self.assertLessEqual(len(result["receipt"]["passes"]), quality.MAX_PASSES)

    def test_the_audit_is_reproducible(self):
        first = run(TEST_E, "en", "essay", Editor())
        second = run(TEST_E, "en", "essay", Editor())
        self.assertEqual(first["text"], second["text"])
        self.assertEqual(first["receipt"]["report"], second["receipt"]["report"])
        self.assertEqual(first["receipt"]["generation"], second["receipt"]["generation"])

    def test_the_input_is_never_changed_and_its_hash_is_recorded(self):
        before = TEST_E
        result = run(TEST_E, "en", "essay", Editor())
        self.assertEqual(TEST_E, before)
        self.assertEqual(result["receipt"]["final"]["sha256_before"], quality.digest(before))


class Budget(unittest.TestCase):
    def test_two_passes_may_not_add_up_to_a_rewrite(self):
        # The real run on the Orion rewrite of Test E: a second pass deleted the closing sentence and the text lost 44 % of its words.
        text = stored("E", "Orion")
        closing = text[text.index("By embracing"):]
        middle = text[text.index("A vast ecosystem"):text.index("Yet remote work")]
        editor = Editor([("unprecedented potential", "", "Generic phrasing.", "repetition", "rewrite"), ("By embracing flexibility", "", "Empty conclusion.", "repetition", "rewrite")],
                        fixes={"unprecedented potential": (middle, "Tools have emerged. "), "By embracing flexibility": (closing, "")})
        result = run(text, "en", "general", editor)
        self.assertGreaterEqual(len(result["text"].split()), 0.74 * len(text.split()))        # never more than a quarter of the words gone
        self.assertIn("fidelity_length", " ".join(str(p["reason"]) for p in result["receipt"]["passes"]))


class GoodText(unittest.TestCase):
    def test_a_good_story_stays_exactly_as_it_is(self):
        editor = Editor()
        result = run(STORY, "en", "story", editor)
        self.assertEqual(result["text"], STORY)
        self.assertFalse(result["changed"])
        self.assertEqual(result["receipt"]["passes"], [])
        self.assertNotIn("fix", editor.all_roles())
        self.assertEqual([f for f in result["receipt"]["report"]["findings"] if f["severity"] == "high"], [])

    def test_a_good_model_story_from_the_real_run_is_not_touched_by_the_rules(self):
        for model in ("Vain", "Vesper"):
            text = stored("A", model)
            result = run(text, "en", "story", Editor())
            self.assertEqual(result["text"], text, model)

    def test_many_edits_are_not_an_improvement(self):
        # A revision that rewrites a lot but keeps every cliché is not "improved".
        rewritten = TEST_E.replace("remote work", "working remotely").replace("teams around the globe", "teams worldwide")
        judged = TOOLS.fidelity.compare(TEST_E, rewritten)
        self.assertGreater(judged["changed_share"], 0.02)
        self.assertFalse(judged["improved"])


class Variant(unittest.TestCase):
    MIXED = ("The colour of the harbour was grey. She organized the neighbours at the center of the square, and said, \"What a colour!\" "
             "The harbour master sighed and counted the boats again, one by one, until the light was gone.")

    def test_mixed_spelling_is_repaired_mechanically_and_quotes_stay(self):
        editor = Editor()
        result = run(self.MIXED, "en", "story", editor)
        self.assertEqual(TOOLS.variant.analyse(result["text"])["variant"], "en-GB")
        self.assertIn("organised", result["text"])
        self.assertIn("\"What a colour!\"", result["text"])                      # quoted speech is never edited
        self.assertEqual(editor.roles().count("fix"), 0)                         # no model was needed for it

    def test_a_consistent_text_is_left_alone(self):
        result = run("The colour of the harbour was grey. She organised the neighbours at the centre of the square.", "en", "story", Editor())
        self.assertFalse(result["changed"])


class Report(unittest.TestCase):
    def test_what_cannot_be_measured_is_said_so(self):
        report = run(STORY, "en", "story", Editor())["receipt"]["report"]
        for name in ("voice_consistency", "instruction_following", "narrative_continuity"):
            self.assertIsNone(report["dimensions"][name]["score"], name)
            self.assertTrue(report["dimensions"][name]["reason"] or report["dimensions"][name]["basis"], name)
        for name in ("natural_language", "ai_pattern_detection", "repetition", "grammar", "clarity"):
            self.assertIsNotNone(report["dimensions"][name]["score"], name)
        self.assertTrue(any("not evidence of who wrote" in note for note in report["notes"]))

    def test_the_plain_text_report_lists_every_finding_with_its_parts(self):
        text = quality.audit_text(run(TEST_E, "en", "essay", Editor())["receipt"])
        for part in ("Human-writing audit", "Overall", "problem:", "suggestion:", "[med]"):
            self.assertIn(part, text)

    def test_the_five_model_outputs_of_test_e_are_still_full_of_generic_phrasing(self):
        # The regression anchor of the commission: the rewrites keep most of the clichés, so the audit must see them.
        for model in ("HauhauCS", "Gemory", "Vain", "Vesper", "Orion"):
            report = run(stored("E", model), "en", "essay", Editor())["receipt"]["report"]
            self.assertLess(report["overall"]["rule_density_after"], 70, model)
            self.assertTrue(any("unprecedented" in f["quote"].lower() or "paradigm" in f["quote"].lower() or "seamless" in f["quote"].lower()
                                or "cutting-edge" in f["quote"].lower() or "leverage" in f["quote"].lower() for f in report["findings"]), model)


if __name__ == "__main__":
    unittest.main()
