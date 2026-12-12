#!/usr/bin/env python3
"""Regression tests of the story quality gates: continuity, racing results, ending, patterns, package validation.

The unchanged `fixtures-story/test2.mdx` is the reference output of the first complete three-chapter story.
Model answers are scripted; the gates, the verdict logic and the package validator are the real code."""

import hashlib
import importlib.util
import json
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_production as production
import creative_studio_storyqa as qa

spec = importlib.util.spec_from_file_location("production_tests", ROOT / "tests/creative-studio-production.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

REFERENCE = ROOT / "tests/fixtures-story/test2.mdx"
VALIDATOR = ROOT / "packages/creative-studio/web/scripts/validate-mdx.mjs"


def png(width=16, height=9):
    return base.png(f"{width}x{height}")


def unique_png(image, size):
    """A valid PNG whose pixels depend on the image id, like real renderings."""
    width, height = (int(v) for v in size.split("x"))
    seed = hashlib.sha256(str(image).encode()).digest()[:3]

    def chunk(name, value):
        return struct.pack(">I", len(value)) + name + value + struct.pack(">I", zlib.crc32(name + value))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\x00" + seed * width) * height)) + chunk(b"IEND", b""))


def package(text, missing=(), corrupt=None):
    """The images a manuscript references, as a package reader. `missing` removes files, `corrupt` maps a name to bytes."""
    files = {"images/cover.png": png(), **{f"images/chapter-{n:02}.png": png(16 + n, 9) for n in (1, 2, 3)}}
    for name in missing:
        files.pop(name, None)
    files.update(corrupt or {})
    return files.get


def compiles(text):
    if not VALIDATOR.exists():
        return None
    done = subprocess.run(["node", str(VALIDATOR)], input=text.encode(), capture_output=True, timeout=30, check=False)
    return done.returncode == 0


def statuses(report):
    return {c["id"]: c["status"] for c in report["checks"] if c["status"] != qa.PASS}


class ReferenceTests(unittest.TestCase):
    def test_the_reference_story_is_unchanged(self):
        recorded = (ROOT / "tests/fixtures-story/test2.mdx.sha256").read_text().split()[0]
        self.assertEqual(hashlib.sha256(REFERENCE.read_bytes()).hexdigest(), recorded)

    def test_reference_references_cover_and_one_image_per_chapter_in_the_right_sections(self):
        text = REFERENCE.read_text()
        refs = qa.references(text)
        self.assertEqual([r["target"] for r in refs], ["images/cover.png", *(f"images/chapter-{n:02}.png" for n in (1, 2, 3))])
        report = qa.validate_package(package(text), text, expected_chapters=[1, 2, 3], compile_mdx=compiles)
        self.assertEqual(report["status"], qa.PASS, report["checks"])


class PackageValidationTests(unittest.TestCase):
    """Cases 5, 6 and 7: illustrations and relative paths in the exported MDX."""

    text = REFERENCE.read_text()

    def validate(self, text=None, **options):
        text = text or self.text
        return qa.validate_package(package(text, **options), text, expected_chapters=[1, 2, 3], compile_mdx=lambda _t: True)

    def test_a_complete_package_passes_every_check(self):
        report = self.validate()
        self.assertEqual(report["status"], qa.PASS)
        self.assertEqual(report["images"], 4)

    def test_a_missing_chapter_illustration_file_fails_and_names_the_chapter(self):
        report = self.validate(missing=("images/chapter-02.png",))
        self.assertEqual(report["status"], qa.FAIL)
        failed = [c for c in report["checks"] if c["status"] == qa.FAIL]
        self.assertEqual([(c["id"], c["slot"]) for c in failed], [("exists", 2)])

    def test_a_chapter_without_any_illustration_reference_fails(self):
        text = self.text.replace("](images/chapter-03.png)", "](images/chapter-03.png)", 1)
        start = text.index("![16:9 chapter illustration") if "![16:9 chapter illustration" in text else 0
        lines = [line for line in text.split("\n") if "](images/chapter-02.png)" not in line]
        report = self.validate("\n".join(lines))
        self.assertEqual(report["status"], qa.FAIL)
        self.assertEqual([(c["id"], c["slot"]) for c in report["checks"] if c["status"] == qa.FAIL], [("illustration_missing", 2)])
        self.assertGreaterEqual(start, 0)

    def test_invalid_relative_paths_fail_before_the_file_is_looked_up(self):
        for target in ("../images/chapter-02.png", "/images/chapter-02.png", "https://example.test/chapter-02.png",
                       "images\\chapter-02.png", "file:///tmp/chapter-02.png", "images/../../chapter-02.png"):
            with self.subTest(target=target):
                report = self.validate(self.text.replace("](images/chapter-02.png)", f"]({target})"))
                self.assertEqual(report["status"], qa.FAIL)
                self.assertIn("path", {c["id"] for c in report["checks"] if c["status"] == qa.FAIL})

    def test_an_image_in_the_wrong_chapter_is_a_mapping_failure(self):
        report = self.validate(self.text.replace("](images/chapter-02.png)", "](images/chapter-03.png)"))
        self.assertEqual(report["status"], qa.FAIL)
        self.assertIn("mapping", {c["id"] for c in report["checks"] if c["status"] == qa.FAIL})

    def test_truncated_corrupt_and_foreign_files_are_not_valid_images(self):
        good = png()
        for name, data, reason in (("truncated", good[:-20], "truncated"), ("bad checksum", good[:40] + b"\x00" + good[41:], "bad_checksum"),
                                   ("jpeg", b"\xff\xd8\xff" + b"0" * 200, "not_a_png"), ("empty", b"", None)):
            with self.subTest(name):
                report = self.validate(corrupt={"images/chapter-01.png": data})
                self.assertEqual(report["status"], qa.FAIL)
                failure = next(c for c in report["checks"] if c["status"] == qa.FAIL)
                self.assertEqual(failure["slot"], 1)
                if reason:
                    self.assertIn(reason, failure["message"])

    def test_a_png_with_missing_image_data_is_rejected(self):
        def chunk(name, value):
            return struct.pack(">I", len(value)) + name + value + struct.pack(">I", zlib.crc32(name + value))
        header = chunk(b"IHDR", struct.pack(">IIBBBBB", 4, 4, 8, 2, 0, 0, 0))
        short = PNG = b"\x89PNG\r\n\x1a\n" + header + chunk(b"IDAT", zlib.compress(b"\x00" * 10)) + chunk(b"IEND", b"")
        self.assertEqual(qa.png_problem(short)[0], "short_image_data")
        self.assertEqual(qa.png_problem(PNG + b"junk")[0], "trailing_data")

    def test_without_a_compiler_the_viewer_check_stays_unchecked(self):
        report = qa.validate_package(package(self.text), self.text, expected_chapters=[1, 2, 3], compile_mdx=None)
        self.assertEqual(report["status"], qa.NOT_CHECKED)
        self.assertEqual(statuses(report), {"mdx": qa.NOT_CHECKED})

    @unittest.skipUnless(VALIDATOR.exists(), "the MDX tool is not installed")
    def test_the_reference_compiles_as_mdx(self):
        self.assertTrue(compiles(self.text))

    def test_an_exported_image_slot_that_is_reused_is_flagged(self):
        files = package(self.text)
        same = png(16, 9)
        report = qa.validate_package({"images/cover.png": same, "images/chapter-01.png": same, "images/chapter-02.png": png(18, 9),
                                      "images/chapter-03.png": png(19, 9)}.get, self.text, expected_chapters=[1, 2, 3],
                                     compile_mdx=lambda _t: True)
        self.assertEqual(report["status"], qa.WARNING)
        self.assertIsNotNone(files)


def race(label, *entries):
    return {"label": label, "classification": [{"driver": d, "position": p, "status": s or "finished"} for d, p, s in entries]}


# What the three chapters of the reference story state, as the extraction would record it.
REFERENCE_RACES = [
    race("Race 1", ("Zoe Volt", 1, None), ("Rhythm Kaur", 2, None), ("Mika", 3, None)),
    race("Race 2", ("Rhythm Kaur", 1, None), ("Zoe", 2, None), ("Mika", 0, "dnf")),
    race("Race 3", ("Mika", 1, None), ("Rhythm", 2, None), ("Zoe", 0, "dnf")),
]


class ChampionshipTests(unittest.TestCase):
    """Case 1 and section 3: race winner and champion are different things, and nothing is invented."""

    def test_riff_racers_points_decide_the_reference_championship(self):
        board = qa.standings(REFERENCE_RACES, qa.RIFF_RACERS)
        self.assertTrue(board["complete"])
        self.assertEqual([(r["driver"], r["min"]) for r in board["table"]],
                         [("Rhythm Kaur", 65), ("Zoe Volt", 45), ("Mika", 41)])
        self.assertEqual(qa.decide(board["table"], qa.RIFF_RACERS, True, board["unnamed_max"])[0]["driver"], "Rhythm Kaur")

    def test_the_last_race_winner_is_not_the_champion(self):
        result = qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, "Mika", True)
        self.assertEqual(result["state"], "contradiction")
        self.assertEqual(result["champion"], "Rhythm Kaur")
        self.assertEqual(result["winners"], {"Race 1": "Zoe Volt", "Race 2": "Rhythm Kaur", "Race 3": "Mika"})

    def test_a_contradicting_championship_statement_is_reported_with_the_computed_table(self):
        for wrong in ("Zoe", "Zoe Volt"):
            result = qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, wrong, True)
            self.assertEqual(result["state"], "contradiction")
            issue, correction = qa.championship_issue(result)
            self.assertIn("Rhythm Kaur 65", issue)
            self.assertIn("A race winner is not automatically the champion", issue)
            self.assertTrue(correction)

    def test_the_matching_champion_is_consistent_whatever_the_name_form(self):
        for right in ("Rhythm", "Rhythm Kaur", "rhythm kaur"):
            self.assertEqual(qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, right, True)["state"], "consistent")

    def test_a_promised_but_undecided_championship_is_unresolved_and_names_the_computed_champion(self):
        result = qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, "", True)
        self.assertEqual(result["state"], "unresolved")
        issue, correction = qa.championship_issue(result)
        self.assertIn("never states who won it", issue)
        self.assertIn("Rhythm Kaur is champion", correction)

    def test_without_scoring_rules_no_points_are_invented(self):
        result = qa.verdict(None, REFERENCE_RACES, "", True)
        self.assertEqual(result["state"], "unresolved")
        self.assertEqual(result["decision"], "rules_missing")
        self.assertNotIn("standings", result)
        self.assertIsNone(result["champion"])
        self.assertIn("Do not invent points", qa.championship_issue(result)[1])
        # A named champion cannot be checked either, but it is not called wrong.
        self.assertEqual(qa.verdict(None, REFERENCE_RACES, "Zoe", True)["state"], "unverifiable")

    def test_a_story_without_a_championship_is_not_judged(self):
        self.assertEqual(qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, "", False)["state"], "not_applicable")

    def test_unstated_results_give_bounds_and_never_a_guessed_champion(self):
        partial = [race("Race 1", ("Zoe", 1, None), ("Rhythm", 2, None)), race("Race 2", ("Rhythm", 1, None))]
        board = qa.standings(partial, qa.RIFF_RACERS)
        self.assertFalse(board["complete"])
        zoe, rhythm = (next(r for r in board["table"] if r["driver"] == n) for n in ("Zoe", "Rhythm"))
        self.assertEqual((zoe["min"], zoe["max"]), (25, 45))
        self.assertEqual((rhythm["min"], rhythm["max"]), (45, 45))
        self.assertEqual(qa.verdict(qa.RIFF_RACERS, partial, "", True)["state"], "unresolved")
        self.assertIsNone(qa.verdict(qa.RIFF_RACERS, partial, "", True)["champion"])

    def test_the_field_is_not_assumed_to_be_the_named_drivers(self):
        # Three named drivers, but an unnamed field could out-score a driver with a single stated result.
        board = qa.standings([race("Race 1", ("Zoe", 1, None))], qa.RIFF_RACERS)
        self.assertEqual(board["unnamed_max"], 20)
        self.assertEqual(qa.decide(board["table"], qa.RIFF_RACERS, board["complete"], board["unnamed_max"])[1], "decided")
        self.assertIsNone(qa.decide(qa.standings([race("R", ("Zoe", 4, None))], qa.RIFF_RACERS)["table"], qa.RIFF_RACERS, True, 25)[0])

    def test_dnf_and_disqualification_score_zero_and_positions_beyond_the_table_too(self):
        races = [race("R1", ("A", 1, None), ("B", 0, "dsq"), ("C", 13, None), ("D", 0, "dnf"))]
        table = {r["driver"]: r["min"] for r in qa.standings(races, qa.RIFF_RACERS)["table"]}
        self.assertEqual(table, {"A": 25, "B": 0, "C": 0, "D": 0})

    def test_ties_follow_the_riff_racers_countback(self):
        # A and B both have 45 points, one win and one second place. The last classified position decides: B was 1st last.
        races = [race("R1", ("A", 1, None), ("B", 2, None)), race("R2", ("B", 1, None), ("A", 2, None))]
        board = qa.standings(races, qa.RIFF_RACERS)
        self.assertEqual({r["min"] for r in board["table"]}, {45})
        champion = qa.decide(board["table"], qa.RIFF_RACERS, True, board["unnamed_max"])
        self.assertEqual((champion[1], champion[0]["driver"]), ("decided", "B"))
        # Equal points (51 each): the driver with the win comes first although the other was better in the last race.
        races = [race("R1", ("A", 1, None), ("B", 2, None)), race("R2", ("A", 4, None), ("B", 2, None)),
                 race("R3", ("A", 4, None), ("B", 5, None))]
        board = qa.standings(races, qa.RIFF_RACERS)
        self.assertEqual({r["min"] for r in board["table"]}, {51})
        self.assertEqual(qa.decide(board["table"], qa.RIFF_RACERS, True, 0)[0]["driver"], "A")

    def test_a_points_table_the_story_defines_itself_wins_over_the_default(self):
        rules = qa.rules_for("Scoring: 10, 6, 3\nA Riff Racers season")
        self.assertEqual(rules["points"], (10, 6, 3))
        self.assertEqual(qa.rules_for("A story about Riff Racers drivers")["id"], "riff-racers")
        self.assertIsNone(qa.rules_for("A story about regional karting"))

    def test_only_strong_championship_words_count_as_a_promise(self):
        self.assertTrue(qa.promise_quote("The championship had begun."))
        self.assertTrue(qa.promise_quote("Die Meisterschaft entscheidet sich im letzten Rennen."))
        self.assertIsNone(qa.promise_quote("She drove like a champion and won the lap."))
        # Real run: "Her first championship point." in a season story that ends with "Next round." decides nothing.
        self.assertIsNone(qa.promise_quote("She crossed it. Second place. Her first championship point."))
        self.assertTrue(qa.points_only("Her first championship point."))
        self.assertFalse(qa.points_only("A championship point, and the championship would be decided in the last race."))
        self.assertTrue(qa.promise_quote("Three-tenths of a second between her and the championship."))

    def test_racing_stories_are_recognised_by_several_terms_not_one(self):
        self.assertTrue(qa.racing_story("karts on the pit lane before the race, lap one"))
        self.assertFalse(qa.racing_story("She watched the race from a window."))


class EndingTests(unittest.TestCase):
    """Case 4: a deliberately open ending is allowed. A story that merely stops is not."""

    @staticmethod
    def answer(**changes):
        base_answer = {name: {"status": "yes", "note": "", "quote": ""} for name in qa.ENDING_ITEMS}
        for name, value in changes.items():
            base_answer[name] = {"status": value, "note": "The last scene does not settle who owns the key.", "quote": "The key"}
        return base_answer

    def test_a_closed_story_passes(self):
        row = qa.ending_row(self.answer(), intended_open=False, quoted=lambda _n: True)
        self.assertEqual(row["status"], qa.PASS)

    def test_an_intended_open_ending_is_not_a_defect(self):
        row = qa.ending_row(self.answer(central_conflict_closed="no", story_ends="no", finale_prepared="partial"),
                            intended_open=True, quoted=lambda _n: True)
        self.assertEqual(row["status"], qa.PASS)
        self.assertTrue(row["intended_open"])

    def test_an_unintended_open_ending_with_quoted_evidence_fails(self):
        row = qa.ending_row(self.answer(central_conflict_closed="no"), intended_open=False, quoted=lambda _n: True)
        self.assertEqual(row["status"], qa.FAIL)
        self.assertIn("central conflict", row["issues"][0]["reason"])

    def test_an_open_ending_does_not_excuse_a_contradiction_or_missing_consequences(self):
        row = qa.ending_row(self.answer(no_open_contradictions="no", consequences="partial"), intended_open=True, quoted=lambda _n: True)
        self.assertEqual(row["status"], qa.FAIL)
        self.assertEqual(len(row["issues"]), 2)

    def test_a_claim_without_verified_evidence_only_warns(self):
        row = qa.ending_row(self.answer(story_ends="no"), intended_open=False, quoted=lambda _n: False)
        self.assertEqual(row["status"], qa.WARNING)

    def test_an_incomplete_checklist_is_never_a_pass(self):
        partial = self.answer()
        partial.pop("finale_prepared")
        self.assertEqual(qa.ending_row(partial, intended_open=False, quoted=lambda _n: True)["status"], qa.NOT_CHECKED)
        self.assertEqual(qa.ending_row(None, intended_open=False, quoted=lambda _n: True)["status"], qa.NOT_CHECKED)

    def test_the_plan_can_declare_the_ending_open(self):
        self.assertTrue(qa.plan_allows_open({"ending": "Ein bewusst offenes Ende: Wer den Schlüssel behält, bleibt offen."}))
        self.assertTrue(qa.plan_allows_open({"resolution": "The final question stays open-ended."}))
        self.assertFalse(qa.plan_allows_open({"ending": "Mara returns the key and the archive reopens."}))


class PatternTests(unittest.TestCase):
    chapters = {
        "1": ("Her heart was pounding. The kart shuddered through the hairpin like a struck drum.\n\n"
              "Mika watched the clock. Mika waited. Mika counted. Mika breathed.\n\n"
              "Her knuckles turned white on the wheel. The track has a heartbeat, she thought, and she let it carry her."),
        "2": ("His heart was pounding as the flag fell. The engine shuddered through the hairpin like a struck drum.\n\n"
              "Mika walked. Mika turned. Mika looked. Mika stopped. Mika stared.\n\n"
              "Knuckles white on the wheel again. The track has a heartbeat, she remembered."),
        "3": ("Her heart was pounding in the dark. A kart shuddered through the hairpin like a struck drum.\n\n"
              "Mika leaned. Mika pushed. Mika held.\n\nShe closed her eyes and listened."),
    }

    def test_recurring_images_reactions_and_constructions_are_found_with_exact_quotes(self):
        found = qa.pattern_candidates(self.chapters)
        kinds = {c["kind"] for c in found}
        self.assertIn("phrase", kinds)
        self.assertIn("reaction", kinds)
        self.assertIn("construction", kinds)
        for candidate in found:
            self.assertIn(candidate["quote"], self.chapters[candidate["chapter"]])
            self.assertIn(candidate["related"]["quote"], self.chapters[candidate["related"]["chapter"]])
        self.assertTrue(any("shuddered through the hairpin" in c["quote"] for c in found))

    def test_a_declared_motif_is_a_leitmotif_and_not_a_candidate(self):
        found = qa.pattern_candidates(self.chapters, motifs=["The track has a heartbeat"])
        self.assertFalse(any("heartbeat" in c["quote"] for c in found))

    def test_dialogue_echoes_are_not_narration_patterns(self):
        text = {"1": '"We hold the line until the bell rings," she said. "We hold the line until the bell rings," he said.',
                "2": '"We hold the line until the bell rings," they said again.'}
        self.assertEqual(qa.pattern_candidates(text), [])

    def test_a_manuscript_without_recurrence_has_no_candidates(self):
        self.assertEqual(qa.pattern_candidates({"1": "The harbour was quiet. Salt hung in the air.",
                                                "2": "Inside, the ledger lay open beside a cold cup of tea."}), [])

    def test_closings_are_the_last_paragraph_of_each_chapter(self):
        closing = qa.chapter_closings(self.chapters)
        self.assertEqual(closing["3"], "She closed her eyes and listened.")


class ReportTests(unittest.TestCase):
    @staticmethod
    def receipt(findings=(), gate=True, status="approved"):
        return {"status": status, "review": {"findings": list(findings), "gate": {"state": []} if gate else None}}

    def report(self, **changes):
        arguments = {"chapters": [self.receipt() for _ in range(3)], "planned": 3, "gates": [{"state": []}] * 3,
                     "endings": {"status": qa.PASS, "summary": "ok", "issues": []},
                     "patterns": {"issues": []}, "languages": {"blocking": False, "open": 0, "issues": []},
                     "racing": None, "images": {"status": qa.PASS, "summary": "ok", "issues": []},
                     "package": {"status": qa.PASS, "summary": "ok", "issues": []}, "completed": True}
        arguments.update(changes)
        return qa.build_report(**arguments)

    def test_a_complete_clean_story_passes_every_check(self):
        report = self.report()
        self.assertEqual(report["overall"], qa.PASS)
        self.assertEqual([c["label"] for c in report["checks"]], [label for _, label in qa.CHECKS])

    def test_an_area_that_did_not_run_is_never_a_pass(self):
        for name, change in (("ending", {"endings": None}), ("patterns", {"patterns": None}), ("illustrations", {"images": None}),
                             ("export", {"package": None}), ("gate", {"gates": [{"state": []}, None, {"state": []}]})):
            with self.subTest(name):
                report = self.report(**change)
                self.assertEqual(report["overall"], qa.NOT_CHECKED)
        self.assertEqual(self.report(completed=False)["overall"], qa.NOT_CHECKED)

    def test_a_confirmed_blocker_fails_and_cites_the_passage(self):
        blocker = {"chapter": "2", "quote": "Mika's engine block lay on the cart.", "related_quote": "She raced on lap six.",
                   "issue": "A removed engine is never replaced.", "severity": "blocking", "status": "confirmed",
                   "category": "plot", "aspect": "plot"}
        report = self.report(chapters=[self.receipt(), self.receipt([blocker]), self.receipt()])
        plot = next(c for c in report["checks"] if c["id"] == "plot")
        self.assertEqual(plot["status"], qa.FAIL)
        self.assertEqual(plot["issues"][0]["quote"], "Mika's engine block lay on the cart.")
        self.assertEqual(plot["issues"][0]["chapter"], "2")
        self.assertEqual(report["overall"], qa.FAIL)

    def test_an_unconfirmed_claim_warns_and_a_refuted_one_is_ignored(self):
        claim = {"chapter": "1", "quote": "q", "issue": "i", "severity": "note", "status": "unconfirmed", "category": "character", "aspect": "character"}
        refuted = {**claim, "status": "refuted", "aspect": "world", "category": "continuity"}
        report = self.report(chapters=[self.receipt([claim, refuted]), self.receipt(), self.receipt()])
        by = {c["id"]: c["status"] for c in report["checks"]}
        self.assertEqual((by["characters"], by["world"], report["overall"]), (qa.WARNING, qa.PASS, qa.WARNING))

    def test_missing_chapters_and_the_championship_are_reported(self):
        report = self.report(chapters=[self.receipt() for _ in range(2)], gates=[{"state": []}] * 2)
        self.assertEqual(next(c for c in report["checks"] if c["id"] == "chapters")["status"], qa.FAIL)
        racing = qa.verdict(qa.RIFF_RACERS, REFERENCE_RACES, "", True)
        report = self.report(racing=racing)
        row = next(c for c in report["checks"] if c["id"] == "championship")
        self.assertEqual(row["status"], qa.FAIL)
        self.assertEqual(next(c for c in report["checks"] if c["id"] == "plot")["status"], qa.FAIL)

    def test_package_rows_split_illustrations_from_the_rest_of_the_export(self):
        text = REFERENCE.read_text()
        good = qa.validate_package(package(text), text, expected_chapters=[1, 2, 3], compile_mdx=lambda _t: True)
        images, export = qa.package_rows(good, completed=True)
        self.assertEqual((images["status"], export["status"]), (qa.PASS, qa.PASS))
        bad = qa.validate_package(package(text, missing=("images/chapter-03.png",)), text, expected_chapters=[1, 2, 3],
                                  compile_mdx=lambda _t: True)
        images, export = qa.package_rows(bad, completed=False)
        self.assertEqual(images["status"], qa.FAIL)
        self.assertEqual(images["issues"][0]["chapter"], 3)
        self.assertEqual(export["status"], qa.NOT_CHECKED)
        self.assertEqual(qa.package_rows(None, completed=False)[0]["status"], qa.NOT_CHECKED)


def prose(chapter, extra=""):
    return (f"Mika stood in the pit lane before race {chapter} and watched the karts roll onto the grid for lap one. "
            f"The engine was warm and the track was wet. {extra}").strip()


class QuantityCorrectionTests(unittest.TestCase):
    """Real run on a generated chapter: the smallest fix of a continuity defect is often a number, and the validator refused it."""
    TEXT = ("Mika approached the jump second. Airtime: 2.4 seconds. Landing: clean. "
            "Three karts swept past her in the next two seconds. Seventh. From third to seventh in one straight.")

    def finding(self, text, **extra):
        start = self.TEXT.index(text)
        return {"status": "confirmed", "category": "continuity", "start": start, "end": start + len(text),
                "correction": "Change the airtime for jump two from 2.4 seconds to 2.1 seconds to match the rule. "
                              "Change Three karts to Four karts.", "related_quote": "Jump two: 2.1 seconds.", **extra}

    def patch(self, before, after, target=None, **extra):
        with base.Fixture() as f:
            skill = f.worker.fiction()[0]
            return production.patch_text(self.TEXT, [{"before": before, "after": after}], [], skill,
                                         targets=[target or self.finding(before, **extra)], canon="Jump two: 2.1 seconds.")

    def test_a_number_the_verified_finding_names_may_be_changed(self):
        self.assertIn("Airtime: 2.1 seconds.", self.patch("Airtime: 2.4 seconds.", "Airtime: 2.1 seconds."))
        self.assertIn("Four karts swept", self.patch("Three karts swept past her", "Four karts swept past her"))

    def test_a_number_the_finding_does_not_name_is_refused(self):
        for before, after in (("Airtime: 2.4 seconds.", "Airtime: 3.0 seconds."), ("Three karts swept past her", "Nine karts swept past her")):
            with self.subTest(after=after), self.assertRaisesRegex(production.PlanError, "production_patch_invalid"):
                self.patch(before, after)

    def test_it_needs_a_confirmed_continuity_finding_and_never_renames_anyone(self):
        for extra in ({"status": "unconfirmed"}, {"category": "naturalness"}):
            with self.subTest(extra=extra), self.assertRaisesRegex(production.PlanError, "production_patch_invalid"):
                self.patch("Airtime: 2.4 seconds.", "Airtime: 2.1 seconds.", **extra)
        text = "Mika Blaze approached the jump second. Airtime: 2.4 seconds."
        with base.Fixture() as f, self.assertRaisesRegex(production.PlanError, "production_patch_invalid"):
            production.patch_text(text, [{"before": "Mika Blaze approached the jump second. Airtime: 2.4 seconds.",
                                          "after": "Zoe Volt approached the jump second. Airtime: 2.1 seconds."}], [], f.worker.fiction()[0],
                                  targets=[{"status": "confirmed", "category": "continuity", "start": 0, "end": len(text),
                                            "correction": "Use 2.1 seconds.", "related_quote": ""}])


class PipelineTests(unittest.TestCase):
    """The gates inside the real production state machine, with scripted model answers."""

    def plan(self, **ending):
        plan = base.example_plan()
        template = plan["chapters"][0]
        plan["setting"] = "A kart racing league: every race has laps, a pit lane and a championship."
        plan["chapters"] = [{**template, "title": f"Race {n}", "beats": f"Race {n} on the circuit.", "minimum": 20, "maximum": 90}
                            for n in (1, 2, 3)]
        plan.update(ending)
        return production.validate_plan(plan)

    def run_story(self, f, model, plan=None, *, stop=("paused", "failed", "completed"), checkpoints=300):
        f.create()
        saved = f.change("save-plan", plan=plan or self.plan())
        f.change("approve-plan", version=saved["version"])
        f.identifier = f.change("start", version=saved["version"], mode="automatic")["id"]
        f.worker.call = model
        f.worker.image_bytes = lambda image, size: unique_png(image, size)
        every = (*stop, "paused")
        job = f.drive(stop=every, checkpoints=checkpoints)
        # The art review is the author's step after the last chapter; the quality gates are judged after it.
        while job["state"] == "paused" and json.loads(job["result"]).get("pause_reason") == "art":
            f.change("approve-art", job_id=f.identifier)
            job = f.drive(stop=every, checkpoints=checkpoints)
        return job

    @staticmethod
    def scripted(*, gate=None, races=None, ending=None, patterns=None, rewrite=None, chapters=None):
        """A model whose gates answer from callables over (prompt, state)."""
        seen = {"prompts": []}

        def model(lang, role, prompt, tokens, schema=None):
            keys = schema["properties"] if schema else {}
            def answer(value):
                return json.dumps(value), {"model_id": "fixture", "role": role, "skills": [
                    {"name": name, "version": "fixture"} for name in {"human-audit": ("human-writing",), "audit": ("story-writing",)}.get(role, ())]}, "stop"
            if role == "write":
                chapter = int(prompt.split("of chapter ")[1].split(",")[0])
                return (chapters or prose)(chapter), {"model_id": "fixture", "role": role}, "stop"
            if "state" in keys and gate:
                seen["prompts"].append(prompt)
                return answer(gate(prompt))
            if "races" in keys and races:
                return answer(races(prompt))
            if "central_conflict_closed" in keys and ending:
                return answer(ending(prompt))
            if "findings" in keys and "leitmotif" in json.dumps(keys) and patterns:
                return answer(patterns(prompt))
            if "verdicts" in keys and gate:
                return answer({"verdicts": [{"index": str(i), "status": "confirmed", "reason": "The two passages state incompatible facts."}
                                            for i in range(prompt.count('"index"'))]})
            if ("edits" in keys or "addition" in keys) and rewrite:
                return answer(rewrite(prompt))
            if "safe" in keys:
                return answer({"safe": "yes", "reason": "The edit resolves the cited contradiction and changes nothing else."})
            return base.fake_model(lang, role, prompt, tokens, schema)
        model.seen = seen
        return model

    def test_a_clean_story_runs_through_every_gate_unchanged_and_reports_pass(self):
        """Case 8: a story that is already consistent is neither changed nor reported with a doubt."""
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(), stop=("failed", "completed"))
            self.assertEqual(job["state"], "completed", job["result"])
            result = json.loads(job["result"])
            for receipt in result["chapter_results"]:
                self.assertEqual(receipt["corrections"], 0)
                self.assertEqual(receipt["patches"], [])
                self.assertEqual(receipt["original_hash"], receipt["final_hash"])
                self.assertIn("gate", receipt["review"])
            report = production.public_job(job)["quality_report"]
            self.assertEqual({c["id"]: c["status"] for c in report["checks"]},
                             {**{key: qa.PASS for key, _ in qa.CHECKS}}, report)
            self.assertEqual(report["overall"], qa.PASS)

    def test_a_finding_that_concedes_there_is_no_contradiction_never_blocks(self):
        """Real run on test2.mdx: a gap and a repeated dialogue line were confirmed as blockers; neither is a contradiction."""
        gap = ("The gap is unexplained rather than directly contradicted. This is not a contradiction if qualifying occurred "
               "off-page before the start.")
        self.assertTrue(qa.hedged(gap))
        self.assertTrue(qa.hedged("The repetition reads as an accidental restatement rather than a deliberate motif."))
        self.assertFalse(qa.hedged("Mika's engine block was removed in the garage and she races with it in race 2."))
        sentence = "The engine was warm and the track was wet."

        def gate(prompt):
            if "race 2" in prompt:
                return {"findings": [{"quote": sentence, "related_quote": "Mika stood in the pit lane before race 2",
                                      "issue": gap, "correction": "Add a brief reference to qualifying before the start.",
                                      "aspect": "continuity", "severity": "blocking"}], "state": []}
            return {"findings": [], "state": []}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(gate=gate), stop=("failed", "completed"))
            self.assertEqual(job["state"], "completed", job["result"])
            second = json.loads(job["result"])["chapter_results"][1]
            self.assertEqual(second["corrections"], 0)
            kept = [x for x in second["review"]["findings"] if x.get("gate")]
            self.assertTrue(kept and all(x["status"] == "unconfirmed" and x["severity"] == "editorial" for x in kept))

    def test_the_ledger_of_an_earlier_chapter_reaches_the_next_chapters_gate(self):
        ledger = {"kind": "damage", "status": "open", "fact": "Mika's engine block was removed from her kart.",
                  "quote": "The engine was warm and the track was wet."}
        calls = []

        def gate(prompt):
            calls.append(prompt)
            return {"findings": [], "state": [ledger] if "race 1" in prompt else []}
        with base.Fixture() as f:
            model = self.scripted(gate=gate)
            self.run_story(f, model, stop=("failed", "completed", "paused"))
        later = [p for p in calls if "race 2" in p]
        self.assertTrue(later)
        self.assertIn("Mika's engine block was removed from her kart.", later[0])
        self.assertIn("STORY STATE LEDGER" if False else "PRIOR CHAPTER OBSERVATIONS", later[0])

    def test_a_defect_without_repair_is_a_verified_blocker_that_is_revised_at_most_twice_and_keeps_the_original(self):
        """Case 2 and 3: a verified contradiction is corrected minimally and rechecked; the original stays."""
        sentence = "The engine was warm and the track was wet."

        def gate(prompt):
            if "race 2" in prompt and "after the swap" not in prompt:
                return {"findings": [{"quote": sentence, "related_quote": "Mika stood in the pit lane before race 2",
                                      "issue": "Mika's engine block was removed in the garage and never replaced before she races.",
                                      "correction": "Show the engine replacement before the race start.", "aspect": "plot", "severity": "blocking"}],
                        "state": []}
            return {"findings": [], "state": []}

        def rewrite(prompt):
            return {"edits": [{"before": sentence, "after": "The engine was warm after the swap and the track was wet."}]}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(gate=gate, rewrite=rewrite), stop=("failed", "completed"))
            self.assertEqual(job["state"], "completed", job["result"])
            second = json.loads(job["result"])["chapter_results"][1]
            self.assertEqual(second["corrections"], 1)
            self.assertIn("after the swap", production.managed_docs(f.conn, f.pid)[1]["body"])
            self.assertNotEqual(second["original_hash"], second["final_hash"])
            self.assertEqual(second["original_version"] + 1, second["version"])
            history = second["quality_history"]
            blockers = [x for h in history for x in h.get("review", {}).get("findings", []) if x.get("severity") == "blocking"]
            self.assertTrue(blockers and blockers[0]["aspect"] == "plot")
            self.assertEqual(production.public_job(job)["quality_report"]["overall"], qa.PASS)

    def test_a_contradiction_that_stays_unresolved_after_two_revisions_is_reported_not_passed(self):
        sentence = "The engine was warm and the track was wet."

        def gate(prompt):
            if "race 2" in prompt:
                return {"findings": [{"quote": sentence, "related_quote": "Mika stood in the pit lane before race 2",
                                      "issue": "The engine block removed in the garage is never replaced.",
                                      "correction": "Show the engine replacement before the start.", "aspect": "plot", "severity": "blocking"}], "state": []}
            return {"findings": [], "state": []}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(gate=gate, rewrite=lambda _p: {"edits": []}))
            self.assertEqual(job["state"], "paused")
            result = json.loads(job["result"])
            self.assertEqual(result["pause_reason"], "blocker")
            self.assertEqual(result["current"]["passes"], 2)
            self.assertEqual(result["detail"][0]["aspect"], "plot")
            report = production.public_job(job)["quality_report"]
            plot = next(c for c in report["checks"] if c["id"] == "plot")
            self.assertNotEqual(report["overall"], qa.PASS)
            self.assertEqual(production.managed_docs(f.conn, f.pid)[1]["body"], prose(2))
            self.assertEqual(plot["status"], qa.NOT_CHECKED)

    def test_a_championship_promise_without_a_decision_blocks_the_last_chapter_and_a_revision_resolves_it(self):
        """Case 1 end to end: three races, no champion named, the scoring rules of the world known."""
        plan = self.plan()
        plan["setting"] += " The Riff Racers championship uses the Riff Racers points."
        results = {1: [("Zoe Volt", 1), ("Rhythm Kaur", 2), ("Mika", 3)], 2: [("Rhythm Kaur", 1), ("Zoe Volt", 2)],
                   3: [("Mika", 1), ("Rhythm Kaur", 2)]}
        outcomes = {2: {"Mika": "dnf"}, 3: {"Zoe Volt": "dnf"}}

        def body(chapter):
            return prose(chapter, "The championship would be decided in the last race. " if chapter == 3 else "")

        def races(prompt):
            chapter = int(prompt.split("before race ")[1].split(" ")[0])
            quote = f"Mika stood in the pit lane before race {chapter}"
            entries = [{"driver": d, "position": p, "status": "finished", "quote": quote} for d, p in results[chapter]]
            entries += [{"driver": d, "position": 0, "status": s, "quote": quote} for d, s in outcomes.get(chapter, {}).items()]
            decided = "The Riff Racers championship went to Rhythm Kaur." in prompt
            promise = "The championship would be decided in the last race." in prompt
            return {"races": [{"label": f"Race {chapter}", "classification": entries}], "field": [],
                    "championship": {"promised": "yes" if promise else "no",
                                     "promise_quote": "The championship would be decided in the last race." if promise else "",
                                     "champion": "Rhythm Kaur" if decided else "",
                                     "decision_quote": "The Riff Racers championship went to Rhythm Kaur." if decided else ""}}

        def rewrite(prompt):
            self.assertIn("the champion is Rhythm Kaur", prompt)
            self.assertIn("Rhythm Kaur 65 points", prompt)
            return {"addition": "The Riff Racers championship went to Rhythm Kaur."}
        with base.Fixture() as f:
            model = self.scripted(gate=lambda _p: {"findings": [], "state": []}, races=races, rewrite=rewrite, chapters=body)
            job = self.run_story(f, model, plan, stop=("failed", "completed"))
            self.assertEqual(job["state"], "completed", job["result"])
            third = json.loads(job["result"])["chapter_results"][2]
            self.assertEqual(third["corrections"], 1)
            racing = third["review"]["gate"]["racing"]
            self.assertEqual((racing["state"], racing["champion"]), ("consistent", "Rhythm Kaur"))
            blockers = [x for h in third["quality_history"] for x in h["review"]["findings"] if x.get("method") == "championship_logic"]
            self.assertEqual(blockers[0]["severity"], "blocking")
            self.assertIn("Rhythm Kaur 65", blockers[0]["issue"])
            report = production.public_job(job)["quality_report"]
            self.assertEqual(next(c for c in report["checks"] if c["id"] == "championship")["status"], qa.PASS)

    def test_a_championship_the_text_decides_wrongly_pauses_instead_of_passing(self):
        plan = self.plan()
        plan["setting"] += " The Riff Racers championship uses the Riff Racers points."
        order = {1: [("Zoe Volt", 1), ("Rhythm Kaur", 2)], 2: [("Rhythm Kaur", 1), ("Zoe Volt", 2)], 3: [("Mika", 1), ("Rhythm Kaur", 2)]}

        def body(chapter):
            return prose(chapter, "Mika won the championship. " if chapter == 3 else "")

        def races(prompt):
            chapter = int(prompt.split("before race ")[1].split(" ")[0])
            quote = f"Mika stood in the pit lane before race {chapter}"
            final = chapter == 3
            return {"races": [{"label": f"Race {chapter}", "classification": [
                        {"driver": d, "position": p, "status": "finished", "quote": quote} for d, p in order[chapter]]}],
                    "field": [], "championship": {"promised": "yes" if final else "no", "promise_quote": "Mika won the championship." if final else "",
                                                 "champion": "Mika" if final else "", "decision_quote": "Mika won the championship." if final else ""}}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(gate=lambda _p: {"findings": [], "state": []}, races=races,
                                                  rewrite=lambda _p: {"edits": []}, chapters=body), plan)
            self.assertEqual(job["state"], "paused")
            detail = json.loads(job["result"])["detail"]
            self.assertEqual(detail[0]["method"], "championship_logic")
            self.assertIn("A race winner is not automatically the champion", detail[0]["issue"])

    def test_a_deliberately_open_ending_completes_while_an_accidental_one_is_reported(self):
        def ending(prompt):
            return {**{name: {"status": "yes", "note": "", "quote": ""} for name in qa.ENDING_ITEMS},
                    "central_conflict_closed": {"status": "no", "note": "The rivalry stays unsettled after the last race.",
                                                "quote": "Mika stood in the pit lane before race 3"},
                    "story_ends": {"status": "no", "note": "The final scene stops with the question still open.",
                                   "quote": "Mika stood in the pit lane before race 3"},
                    "open_ending": "intended", "open_evidence": "Mika stood in the pit lane before race 3"}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(ending=ending), self.plan(ending="Bewusst offenes Ende: Der Wettstreit bleibt offen."),
                                 stop=("failed", "completed"))
            self.assertEqual(json.loads(job["result"])["whole_review"]["ending"]["status"], qa.PASS)
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(ending=lambda p: {**ending(p), "open_ending": "unintended"}), stop=("failed", "completed"))
            report = production.public_job(job)["quality_report"]
            self.assertEqual(next(c for c in report["checks"] if c["id"] == "ending")["status"], qa.FAIL)
            self.assertEqual(report["overall"], qa.FAIL)
            self.assertEqual(job["state"], "completed")

    def test_recurring_patterns_are_warnings_with_quotes_and_leitmotifs_are_left_alone(self):
        def patterns(_prompt):
            return {"findings": [
                {"kind": "metaphor", "chapter": "2", "leitmotif": "no", "quote": "The engine was warm", "related_quote": "The engine was warm",
                 "issue": "The same warm-engine image opens every race scene.", "suggestion": "Vary the opening image."},
                {"kind": "emotion", "chapter": "1", "leitmotif": "yes", "quote": "the track was wet", "related_quote": "",
                 "issue": "A deliberate motif of weather.", "suggestion": ""},
                {"kind": "other", "chapter": "1", "leitmotif": "no", "quote": "an invented quote", "related_quote": "",
                 "issue": "This sentence does not exist in the manuscript.", "suggestion": ""}]}
        with base.Fixture() as f:
            job = self.run_story(f, self.scripted(patterns=patterns), stop=("failed", "completed"))
            row = next(c for c in production.public_job(job)["quality_report"]["checks"] if c["id"] == "human_writing")
            self.assertEqual(row["status"], qa.WARNING)
            self.assertEqual([i["quote"] for i in row["issues"]], ["The engine was warm"])
            self.assertEqual(job["state"], "completed")

    def test_a_gate_with_an_unusable_answer_is_retried_once_and_then_left_unchecked(self):
        calls = {"n": 0}

        def broken(lang, role, prompt, tokens, schema=None):
            keys = schema["properties"] if schema else {}
            if "central_conflict_closed" in keys:
                calls["n"] += 1
                return "not json", {"model_id": "fixture", "role": role}, "stop"
            return base.fake_model(lang, role, prompt, tokens, schema)
        with base.Fixture() as f:
            job = self.run_story(f, broken, stop=("failed", "completed"))
            self.assertEqual(job["state"], "completed")
            self.assertEqual(calls["n"], 2)
            report = production.public_job(job)["quality_report"]
            self.assertEqual(next(c for c in report["checks"] if c["id"] == "ending")["status"], qa.NOT_CHECKED)
            self.assertEqual(report["overall"], qa.NOT_CHECKED)

    def test_a_broken_image_in_the_package_is_regenerated_once_without_writing_the_story_again(self):
        writes = []

        def model(lang, role, prompt, tokens, schema=None):
            if role == "write":
                writes.append(prompt)
            return self.scripted()(lang, role, prompt, tokens, schema)
        with base.Fixture() as f:
            built = []

            def damaged(image, size):
                data = unique_png(image, size)
                built.append(image)
                # The third file of the first export, chapter 2's image, is written truncated once.
                return data[:-20] if len(built) == 3 else data
            f.create()
            saved = f.change("save-plan", plan=self.plan())
            f.change("approve-plan", version=saved["version"])
            f.identifier = f.change("start", version=saved["version"], mode="automatic")["id"]
            f.worker.call = model
            f.worker.image_bytes = damaged
            job = f.drive(stop=("paused", "failed", "completed"))
            while job["state"] == "paused":
                # The regenerated image changes the art, so the author's art review is asked for again.
                f.change("approve-art", job_id=f.identifier)
                job = f.drive(stop=("paused", "failed", "completed"))
            self.assertEqual(job["state"], "completed", json.loads(job["result"]).get("detail"))
            result = json.loads(job["result"])
            self.assertEqual(result["image_repairs"], {"2": 1})
            self.assertEqual(len(writes), len(set(writes)))
            self.assertEqual([c["corrections"] for c in result["chapter_results"]], [0, 0, 0])
            self.assertEqual([d["body"] for d in production.managed_docs(f.conn, f.pid)], [prose(n) for n in (1, 2, 3)])
            self.assertEqual(f.conn.execute("SELECT count(*) FROM jobs WHERE service='image'").fetchone()[0], 5)
            report = production.public_job(job)["quality_report"]
            self.assertEqual(report["overall"], qa.PASS, report)
            self.assertEqual(result["package_check"]["status"], qa.PASS)


if __name__ == "__main__":
    unittest.main(verbosity=1)
