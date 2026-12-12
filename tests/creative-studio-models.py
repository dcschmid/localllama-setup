#!/usr/bin/env python3
"""Model register, per-chat model and model comparison, against a fake llama.cpp router.

    python3 tests/creative-studio-models.py [-v]

The studio runs as a real subprocess (temporary data, config and model directories); the router is ``FakeRouter`` with the
``--models-max 1`` behaviour of the real one. Real models are covered by tests/creative-studio-models-real.py.
"""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "libexec/llama-creative-studio"
sys.path.insert(0, str(ROOT / "libexec"))
sys.path.insert(0, str(ROOT / "tests"))
# The comparison engine is exercised with the five retired Gemma models active again; the single-model operation of the
# studio is covered by tests/creative-studio-single-model.py.
os.environ["CREATIVE_STUDIO_ACTIVE_MODELS"] = "hauhau,gemory,vain,vesper,orion"
import creative_studio_models as cm                         # noqa: E402
from creative_studio_router_fake import FakeRouter          # noqa: E402

ALIASES = [item["alias"] for item in cm.REGISTER] + ["creative-writing", "human-audit", "human-rewrite", "human-writing", "research"]


class Studio:
    """The real studio process with a fake router and sparse stand-ins for the five GGUF files."""

    def __init__(self, router, missing=(), extra_env=None, port=None):
        self.router, self.missing, self.extra_env, self.port = router, set(missing), extra_env or {}, port

    def __enter__(self):
        self.temp = tempfile.TemporaryDirectory(prefix="studio-models-")
        root = Path(self.temp.name)
        models = root / "models"
        models.mkdir()
        for item in cm.REGISTER:
            if item["id"] in self.missing:
                continue
            with open(models / item["file"], "wb") as handle:
                handle.truncate(item["size"])               # a sparse file of exactly the published size
        with socket.socket() as allocator:
            allocator.bind(("127.0.0.1", 0))
            port = self.port or allocator.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        env = os.environ | {"XDG_DATA_HOME": str(root / "data"), "XDG_CONFIG_HOME": str(root / "config"), "XDG_STATE_HOME": str(root / "state"),
                            "CREATIVE_STUDIO_PORT": str(port), "CREATIVE_STUDIO_ROUTER": self.router.url, "CREATIVE_STUDIO_IMAGES": self.router.url,
                            "CREATIVE_STUDIO_RESEARCH": self.router.url, "CREATIVE_STUDIO_MODELS": str(models), "PYTHONDONTWRITEBYTECODE": "1",
                            "CREATIVE_STUDIO_WEB": str(ROOT / "packages/creative-studio/web/dist")} | self.extra_env
        self.log = (root / "server.log").open("w+")
        self.process = subprocess.Popen([sys.executable, str(BACKEND), "serve"], env=env, stdout=self.log, stderr=self.log)
        for _ in range(120):
            try:
                if self.get("/health")["ok"]:
                    return self
            except OSError:
                if self.process.poll() is not None:
                    break
                time.sleep(.1)
        self.log.seek(0)
        raise RuntimeError("studio did not start: " + self.log.read())

    def __exit__(self, *_):
        self.process.terminate()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
        self.log.close()
        self.temp.cleanup()

    def call(self, path, body=None, *, timeout=20):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.url + "/api" + path, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)

    get = call

    def error(self, path, body=None):
        try:
            self.call(path, body)
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, json.load(exc)
        raise AssertionError("expected an error from " + path)

    def chat(self, title="Test"):
        return self.call("/sessions", {"title": title})["id"]

    def dispatch(self, session, text, **extra):
        return self.call("/chat/dispatch", {"workflow": "chat", "mode": "auto", "default_lang": "en", "request_id": uuid.uuid4().hex,
                                            "session_id": session, "text": text, **extra})

    def wait(self, comparison, states=("completed", "partial", "failed", "cancelled"), timeout=60):
        end = time.time() + timeout
        while time.time() < end:
            found = self.call("/comparisons/" + comparison)
            if found["state"] in states:
                return found
            time.sleep(.2)
        raise AssertionError("comparison did not finish: " + json.dumps(found)[:400])


def runs_by_model(found):
    return {run["model_id"]: run for run in found["runs"]}


class Parsing(unittest.TestCase):
    def test_register_is_complete_and_separates_licence_from_uncensored(self):
        self.assertEqual([m["id"] for m in cm.REGISTER], ["hauhau", "gemory", "vain", "vesper", "orion"])
        for model in cm.REGISTER:
            self.assertEqual(len(model["sha256"]), 64)
            self.assertEqual(len(model["revision"]), 40)
            self.assertIn("status", model["license"])
            self.assertIn("status", model["uncensored"])
            self.assertFalse(model["uncensored"]["locally_verified"])
            self.assertNotEqual(model["license"]["commercial_release"], "approved")
        self.assertEqual(cm.BY_ID["vesper"]["uncensored"]["status"], "not_verified")
        self.assertEqual(cm.BY_ID["orion"]["license"]["status"], "unclear")
        self.assertEqual(cm.BY_ID["orion"]["license"]["commercial_release"], "blocked")

    def test_chat_wording(self):
        every = [m["id"] for m in cm.REGISTER]
        found = cm.compare_request("Compare all five models using this story prompt: Write about a lighthouse keeper who finds a door in the sea.")
        self.assertEqual((found["models"], found["test"], found["blind"]), (every, None, False))
        self.assertTrue(found["prompt"].startswith("Write about a lighthouse"))
        found = cm.compare_request("Run this game narrative brief with Gemory, Vain and Orion:\nDesign a quest about a stolen bell.")
        self.assertEqual(found["models"], ["gemory", "vain", "orion"])
        self.assertIsNone(found["test"])                             # the user's own brief, not the stored test
        self.assertEqual(found["prompt"], "Design a quest about a stolen bell.")
        found = cm.compare_request("Vergleiche alle fünf Modelle mit Test D, blind")
        self.assertEqual((found["test"], found["blind"], found["models"]), ("D", True, every))
        self.assertEqual(found["prompt"], cm.TEST_BY_ID["D"]["prompt"])
        self.assertIsNone(cm.compare_request("Compare all five models using this story prompt.")["prompt"])
        for text in ("Compare the two characters in my story", "Write a story about Vain, the thief", "Write me a poem about five models",
                     "Was ist Gemory?", "Hallo"):
            self.assertIsNone(cm.compare_request(text), text)

    def test_tests_are_versioned_and_complete(self):
        self.assertEqual([t["id"] for t in cm.TESTS], list("ABCDE"))
        for item in cm.TESTS:
            self.assertEqual(item["version"], cm.TEST_VERSION)
            self.assertGreater(len(item["prompt"]), 150)
        self.assertEqual(len(cm.CRITERIA["story"]), 11)
        self.assertEqual(len(cm.CRITERIA["game"]), 11)

    def test_checksum_of_a_local_file(self):
        with tempfile.TemporaryDirectory() as directory:
            blob = Path(directory) / "tiny.gguf"
            blob.write_bytes(b"gguf" * 1000)
            import hashlib
            digest = hashlib.sha256(blob.read_bytes()).hexdigest()
            model = {"id": "tiny", "file": "tiny.gguf", "size": 4000, "sha256": digest, "revision": "r", "repo": "x/y"}
            files = cm.Files(directory, Path(directory) / "checks.json")
            self.assertTrue(files.status(model)["complete"])
            self.assertFalse(files.status(model)["checksum"]["verified"])
            self.assertTrue(files.verify(model)["match"])
            self.assertTrue(files.status(model)["checksum"]["verified"])
            blob.write_bytes(b"gguf" * 999)
            self.assertFalse(files.status(model)["complete"])              # shorter file: incomplete, and the old checksum no longer counts
            self.assertFalse(files.status(model)["checksum"]["verified"])
            self.assertFalse(files.verify(model)["match"])
            with self.assertRaises(cm.ModelError):
                files.verify({**model, "file": "missing.gguf"})

    def test_auto_scores_do_not_rate_quality(self):
        scores = cm.auto_scores("She waited at the door. She waited at the window. She waited at the stairs. “Go,” he said.", None, 1500)
        self.assertEqual(scores["words"]["value"], 18)
        self.assertLess(scores["words"]["deviation"], 0)
        self.assertGreater(scores["repeated_sentence_openers"]["value"], .5)
        self.assertEqual(scores["dialogue_lines"]["value"], 1)


class Register(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.router = FakeRouter(ALIASES)
        cls.studio = Studio(cls.router, missing=("orion",)).__enter__()
        cls.addClassCleanup(cls.router.close)
        cls.addClassCleanup(cls.studio.__exit__)

    def test_register_endpoint_reports_files_presets_and_256k(self):
        found = self.studio.call("/models")
        by_id = {m["id"]: m for m in found["models"]}
        self.assertEqual(list(by_id), ["hauhau", "gemory", "vain", "vesper", "orion"])
        self.assertEqual(found["context"], {"context_size": 262144, "max_output_tokens": 8192, "parallel_slots": 1,
                                            "auto_compaction_threshold": 0.85, "allow_context_reduction": False})
        self.assertTrue(by_id["vain"]["usable"])
        self.assertTrue(by_id["vain"]["router"]["context_ok"])
        self.assertFalse(by_id["orion"]["usable"])                             # the file is missing: visible, not hidden
        self.assertFalse(by_id["orion"]["file_status"]["present"])
        self.assertEqual(by_id["vesper"]["uncensored"]["status"], "not_verified")
        self.assertEqual(by_id["orion"]["license"]["commercial_release"], "blocked")
        self.assertEqual(by_id["gemory"]["alias"], "story")

    def test_checksum_for_unknown_model_and_missing_file(self):
        self.assertEqual(self.studio.error("/models/nope/verify", {})[0], 404)
        self.assertEqual(self.studio.error("/models/orion/verify", {})[0], 404)

    def test_schema_is_migrated(self):
        self.assertEqual(self.studio.call("/comparisons")["comparisons"], [])
        self.assertEqual(len(self.studio.call("/comparison-tests")["tests"]), 5)


class Comparison(unittest.TestCase):
    def setUp(self):
        self.router = FakeRouter(ALIASES)
        self.studio = Studio(self.router).__enter__()

    def tearDown(self):
        self.studio.__exit__()
        self.router.close()

    def start(self, **extra):
        body = {"models": [m["id"] for m in cm.REGISTER], "prompt": "Write a short English story about a lighthouse keeper.", **extra}
        return self.studio.call("/comparisons", body)["comparison_id"]

    def test_all_five_models_one_after_the_other_with_identical_requests(self):
        sid = self.studio.chat()
        found = self.studio.wait(self.start(session_id=sid))
        self.assertEqual(found["state"], "completed")
        self.assertEqual(len(found["runs"]), 5)
        self.assertEqual(self.router.max_loaded, 1)                                    # never two large models at once
        order = [event for event in self.router.events if event[0] == "load"]
        self.assertEqual([e[1] for e in order], [m["alias"] for m in cm.REGISTER])
        for index, event in enumerate(self.router.events):
            if event[0] == "load" and index:                                           # every switch unloaded the previous model first
                self.assertEqual(self.router.events[index - 1][0], "unload")
        requests = [r for r in self.router.requests if r.get("stream")]
        self.assertEqual(len(requests), 5)
        base = {k: v for k, v in requests[0].items() if k != "model"}
        for request in requests:
            self.assertEqual({k: v for k, v in request.items() if k != "model"}, base)       # same messages and sampling for everyone
        self.assertEqual(base["temperature"], 0.7)
        self.assertEqual(base["max_tokens"], 8192)
        self.assertFalse(any("chat_template" in k and "file" in k for k in base))            # each model keeps its own template
        for run in found["runs"]:
            self.assertEqual(run["state"], "completed")
            self.assertIn("wrote a short story", run["text"])                             # the original output, unchanged
            metrics = run["metrics"]
            self.assertEqual(metrics["tokens_per_second"], 40.0)
            self.assertEqual(metrics["prompt_tokens"], 40)
            self.assertIsNotNone(metrics["prompt_processing_ms"])
            self.assertGreater(metrics["load"]["load_seconds"], -1)
            self.assertTrue(run["config"]["ok"])
            self.assertEqual(run["config"]["n_ctx"], 262144)
            self.assertEqual(run["config"]["configuration"]["ctx-size"], "262144")
            self.assertIn("license", run["model"])
            self.assertIn("uncensored", run["model"])
            self.assertIn("words", run["scores"]["auto"])
        self.assertEqual(found["sampling"]["temperature"], 0.7)
        self.assertEqual(found["prompt_sha256"], cm.sha(found["prompt"]))

    def test_the_comparison_is_stored_and_listed_in_the_chat(self):
        sid = self.studio.chat()
        comparison = self.start(session_id=sid)
        self.studio.wait(comparison)
        listing = self.studio.call("/comparisons?session_id=" + sid)["comparisons"]
        self.assertEqual([c["id"] for c in listing], [comparison])
        again = self.studio.call("/comparisons/" + comparison)
        self.assertEqual(len(again["runs"]), 5)
        self.assertEqual(self.studio.call("/comparisons?session_id=" + self.studio.chat("other"))["comparisons"], [])

    def test_blind_mode_hides_names_and_metrics_until_reveal(self):
        self.router.text = lambda alias, _payload: "A story of " + str(sum(map(ord, alias))) + " words and a bell."     # carries no model name
        comparison = self.start(blind=True)
        found = self.studio.wait(comparison)
        self.assertTrue(found["blind"] and found["hidden"])
        self.assertEqual(sorted(r["label"] for r in found["runs"]), list("ABCDE"))
        blob = json.dumps(found)
        for forbidden in ("hauhau", "gemory", "vain", "vesper", "orion", "research-code", "tokens_per_second", "license", "uncensored", "Q4_K_M", "models"):
            self.assertNotIn(forbidden, blob, forbidden)
        for run in found["runs"]:
            for key in ("model_id", "metrics", "alias", "model", "config", "request"):
                self.assertNotIn(key, run)
        revealed = self.studio.call(f"/comparisons/{comparison}/reveal", {})
        self.assertFalse(revealed["hidden"])
        self.assertEqual({r["model_id"] for r in revealed["runs"]}, {m["id"] for m in cm.REGISTER})
        self.assertTrue(all("metrics" in r for r in revealed["runs"]))
        self.assertEqual({r["label"] for r in revealed["runs"]}, set("ABCDE"))        # the letters stay what they were while the ratings were given
        stored = self.studio.call("/comparisons/" + comparison)
        self.assertFalse(stored["hidden"])

    def test_reveal_needs_a_finished_blind_comparison(self):
        plain = self.studio.wait(self.start())
        self.assertEqual(self.studio.error(f"/comparisons/{plain['id']}/reveal", {})[1], {"error": "comparison_not_blind"})

    def test_blind_order_is_random_and_stored(self):
        labels = set()
        for _ in range(4):
            labels.add(tuple(m for m in cm.make_labels(["hauhau", "gemory", "vain", "vesper", "orion"], True)))
        self.assertGreater(len(labels), 1)
        self.assertEqual(cm.make_labels(["a", "b"], False), ["a", "b"])

    def test_human_and_automatic_scores_are_kept_apart(self):
        comparison = self.start()
        found = self.studio.wait(comparison)
        run = found["runs"][0]["id"]
        rated = self.studio.call(f"/comparisons/{comparison}/runs/{run}/ratings",
                                 {"ratings": {"natural_english_prose": {"score": 4, "note": "reads well"}, "pacing": 2}})
        first = next(r for r in rated["runs"] if r["id"] == run)
        self.assertEqual(first["scores"]["human"]["natural_english_prose"], {"score": 4, "note": "reads well"})
        self.assertNotIn("natural_english_prose", first["scores"]["auto"])
        self.assertIn("words", first["scores"]["auto"])
        self.assertEqual(self.studio.error(f"/comparisons/{comparison}/runs/{run}/ratings", {"ratings": {"charm": 3}})[1], {"error": "rating_criterion_invalid"})
        self.assertEqual(self.studio.error(f"/comparisons/{comparison}/runs/{run}/ratings", {"ratings": {"pacing": 9}})[1], {"error": "rating_score_invalid"})
        cleared = self.studio.call(f"/comparisons/{comparison}/runs/{run}/ratings", {"ratings": {"pacing": {"score": None}}})
        self.assertNotIn("pacing", next(r for r in cleared["runs"] if r["id"] == run)["scores"]["human"])

    def test_audit_is_stored_apart_from_the_untouched_original(self):
        comparison = self.start()
        found = self.studio.wait(comparison)
        run = found["runs"][0]
        audited = self.studio.call(f"/comparisons/{comparison}/runs/{run['id']}/audit", {})
        updated = next(r for r in audited["runs"] if r["id"] == run["id"])
        self.assertEqual(updated["text"], run["text"])
        self.assertEqual([v["kind"] for v in updated["variants"]], ["audit"])
        self.assertIn("original output is unchanged", updated["variants"][0]["body"])
        revised = self.studio.call(f"/comparisons/{comparison}/runs/{run['id']}/revision", {})
        updated = next(r for r in revised["runs"] if r["id"] == run["id"])
        self.assertEqual(updated["text"], run["text"])
        self.assertEqual([v["kind"] for v in updated["variants"]], ["audit", "revision"])

    def test_a_failing_model_does_not_break_the_others(self):
        self.router.fail.add("vesper")
        found = self.studio.wait(self.start())
        self.assertEqual(found["state"], "partial")
        by_model = runs_by_model(found)
        self.assertEqual(by_model["vesper"]["state"], "failed")
        self.assertEqual(by_model["vesper"]["error"], "generation_interrupted")
        self.assertEqual(by_model["vesper"]["text"], "")                                 # no cut text is kept as a result
        for other in ("hauhau", "gemory", "vain", "orion"):
            self.assertEqual(by_model[other]["state"], "completed")
        self.router.fail.clear()
        self.studio.call(f"/comparisons/{found['id']}/retry", {})
        again = self.studio.wait(found["id"], states=("completed",))
        self.assertEqual(runs_by_model(again)["vesper"]["state"], "completed")
        self.assertEqual(runs_by_model(again)["vain"]["text"], by_model["vain"]["text"])       # finished texts stayed

    def test_a_looping_model_is_stopped_early_kept_for_diagnosis_and_not_retried(self):
        loop = "The workshop was quiet. Clara waited.\n\n\"Why won't you tell me?\"\n\n" + "\"I'm not talking.\"\n\n" * 4000
        self.router.text = lambda alias, _payload: loop if alias == "story" else f"{alias} wrote a short story. \u201cWe should go,\u201d she said. He did not move."
        before = len(self.router.requests)
        found = self.studio.wait(self.start())
        run = runs_by_model(found)["gemory"]
        self.assertEqual((run["state"], run["error"]), ("failed", "generation_collapse"))
        self.assertIn("I'm not talking", run["text"])                                         # what was written is kept, as the original
        self.assertLess(self.router.chunks["story"], 3000)                                     # stopped long before the end of the 4000 lines
        self.assertEqual(len([r for r in self.router.requests[before:] if r["model"] == "story"]), 1)     # no silent second attempt
        self.assertIn("collapse", run["metrics"])
        self.assertEqual(found["state"], "partial")
        for other in ("hauhau", "vain", "vesper", "orion"):
            self.assertEqual(runs_by_model(found)[other]["state"], "completed")
        self.assertEqual(self.router.max_loaded, 1)

    def test_an_audit_variant_is_a_rules_only_report_stored_apart_from_the_original(self):
        found = self.studio.wait(self.start(test_id="E"))
        run = found["runs"][0]
        updated = next(r for r in self.studio.call(f"/comparisons/{found['id']}/runs/{run['id']}/audit", {})["runs"] if r["id"] == run["id"])
        variant = updated["variants"][0]
        self.assertEqual(updated["text"], run["text"])
        self.assertIn("Human-writing audit", variant["body"])
        self.assertIn("rules only", variant["body"])
        self.assertIsNotNone(variant["meta"]["report"]["dimensions"]["natural_language"]["score"])
        self.assertEqual(variant["meta"]["status"], "completed")
        self.assertEqual([m for m in self.router.requests if m["model"] == "human-audit"], [])    # the audit did not call any model

    def test_empty_output_is_a_failure_not_a_result(self):
        self.router.empty.add("orion")
        found = self.studio.wait(self.start())
        self.assertEqual(runs_by_model(found)["orion"]["error"], "empty_output")

    def test_a_reduced_context_is_never_accepted(self):
        self.router.ctx["vain"] = 131072
        found = self.studio.wait(self.start())
        run = runs_by_model(found)["vain"]
        self.assertEqual(run["state"], "failed")
        self.assertEqual(run["error"], "context_mismatch")
        self.assertEqual(run["config"]["n_ctx"], 131072)
        self.assertFalse(run["config"]["ok"])
        self.assertEqual(found["state"], "partial")

    def test_cancel_stops_the_queue(self):
        self.router.delay = .05
        comparison = self.start()
        end = time.time() + 20
        while time.time() < end and self.studio.call("/comparisons/" + comparison)["runs"][0]["state"] not in ("generating", "loading"):
            time.sleep(.05)
        self.studio.call(f"/comparisons/{comparison}/cancel", {})
        found = self.studio.wait(comparison, states=("cancelled", "completed", "partial", "failed"))
        self.assertEqual(found["state"], "cancelled")
        self.assertTrue(all(r["state"] in ("cancelled", "completed") for r in found["runs"]))
        self.assertFalse(any(r["state"] == "completed" and not r["text"] for r in found["runs"]))

    def test_invalid_requests(self):
        for body in ({"models": ["vain"], "prompt": "x" * 30}, {"models": ["vain", "nope"], "prompt": "x" * 30},
                     {"models": ["vain", "orion"], "prompt": "   "}, {"models": "all", "prompt": "x"}, {"models": ["vain", "orion"], "test_id": "Z"}):
            self.assertEqual(self.studio.error("/comparisons", body)[0], 400, body)
        self.assertEqual(self.studio.error("/comparisons/" + "0" * 32 + "/cancel", {})[0], 404)

    def test_stored_test_briefs_run_unchanged(self):
        found = self.studio.wait(self.studio.call("/comparisons", {"models": ["gemory", "vain"], "test_id": "C"})["comparison_id"])
        self.assertEqual(found["prompt"], cm.TEST_BY_ID["C"]["prompt"])
        self.assertEqual((found["test_id"], found["test_version"]), ("C", cm.TEST_VERSION))
        self.assertEqual(self.router.requests[0]["messages"][1]["content"], cm.TEST_BY_ID["C"]["prompt"])


class Restart(unittest.TestCase):
    def test_interrupted_runs_start_again_and_finished_ones_stay(self):
        import sqlite3
        router = FakeRouter(ALIASES)
        router.delay = .4
        studio = Studio(router).__enter__()
        try:
            comparison = studio.call("/comparisons", {"models": ["gemory", "vain"], "prompt": "A story about a bell, please " * 3})["comparison_id"]
            end = time.time() + 20
            while time.time() < end and studio.call("/comparisons/" + comparison)["runs"][0]["state"] != "completed":
                time.sleep(.1)
            data = Path(studio.temp.name) / "data" / "creative-studio" / "studio.sqlite3"
            studio.process.kill()
            studio.process.wait()
            with sqlite3.connect(data) as conn:
                conn.execute("UPDATE comparison_runs SET state='generating',text='half',finished=NULL WHERE model_id='vain'")
                conn.execute("UPDATE comparisons SET state='running'")
            router.delay = 0
            env = os.environ | {"XDG_DATA_HOME": str(Path(studio.temp.name) / "data"), "XDG_CONFIG_HOME": str(Path(studio.temp.name) / "config"),
                                "XDG_STATE_HOME": str(Path(studio.temp.name) / "state"), "CREATIVE_STUDIO_PORT": studio.url.rsplit(":", 1)[1],
                                "CREATIVE_STUDIO_ROUTER": router.url, "CREATIVE_STUDIO_IMAGES": router.url, "CREATIVE_STUDIO_RESEARCH": router.url,
                                "CREATIVE_STUDIO_MODELS": str(Path(studio.temp.name) / "models")}
            studio.process = subprocess.Popen([sys.executable, str(BACKEND), "serve"], env=env, stdout=studio.log, stderr=studio.log)
            for _ in range(100):
                try:
                    studio.get("/health")
                    break
                except OSError:
                    time.sleep(.1)
            found = studio.wait(comparison, states=("completed",))
            self.assertEqual([r["state"] for r in found["runs"]], ["completed", "completed"])
            self.assertNotEqual(runs_by_model(found)["vain"]["text"], "half")
        finally:
            studio.__exit__()
            router.close()


class ChatIntegration(unittest.TestCase):
    def setUp(self):
        self.router = FakeRouter(ALIASES)
        self.studio = Studio(self.router).__enter__()

    def tearDown(self):
        self.studio.__exit__()
        self.router.close()

    def messages(self, sid):
        return self.studio.call(f"/sessions/{sid}/messages")

    def test_chat_request_starts_a_comparison_and_leaves_a_card_in_the_chat(self):
        sid = self.studio.chat()
        answer = self.studio.dispatch(sid, "Run this game narrative brief with Gemory, Vain and Orion:\nDesign a quest about a stolen bell in a drowned city.")
        self.assertTrue(answer["handled"])
        found = self.studio.wait(answer["comparison_id"])
        self.assertEqual([r["model_id"] for r in found["runs"]], ["gemory", "vain", "orion"])
        self.assertEqual(found["prompt"], "Design a quest about a stolen bell in a drowned city.")
        listed = self.messages(sid)
        self.assertEqual([m["role"] for m in listed], ["user", "assistant"])
        self.assertEqual(listed[0]["content"].split(":")[0], "Run this game narrative brief with Gemory, Vain and Orion")
        self.assertEqual(listed[1]["meta"], {"kind": "comparison", "comparison_id": answer["comparison_id"]})
        # the same request id never starts a second comparison
        again = self.studio.call("/chat/dispatch", {"workflow": "chat", "mode": "auto", "default_lang": "en", "request_id": answer["comparison_id"],
                                                     "session_id": sid, "text": "Run this game narrative brief with Gemory, Vain and Orion:\nDesign a quest about a stolen bell in a drowned city."})
        self.assertEqual(again["comparison_id"], answer["comparison_id"])
        self.assertEqual(len(self.studio.call("/comparisons")["comparisons"]), 1)

    def test_a_request_without_a_brief_asks_for_it_and_takes_the_next_message(self):
        sid = self.studio.chat()
        first = self.studio.dispatch(sid, "Compare all five models using this story prompt.")
        self.assertEqual(first["status"], "needs_prompt")
        self.assertEqual(self.studio.call("/comparisons")["comparisons"], [])
        last = self.messages(sid)[-1]
        self.assertEqual(last["meta"]["kind"], "comparison-pending")
        self.assertIn("Test", last["content"])
        second = self.studio.dispatch(sid, "A lighthouse keeper finds a door in the sea and must decide whether to open it.")
        found = self.studio.wait(second["comparison_id"])
        self.assertEqual(len(found["runs"]), 5)
        self.assertTrue(found["prompt"].startswith("A lighthouse keeper"))

    def test_naming_a_stored_test_after_the_question(self):
        sid = self.studio.chat()
        self.studio.dispatch(sid, "Compare Vain and Orion, please. Use the same brief for both.")
        answer = self.studio.dispatch(sid, "Test C")
        found = self.studio.wait(answer["comparison_id"])
        self.assertEqual((found["test_id"], [r["model_id"] for r in found["runs"]]), ("C", ["vain", "orion"]))

    def test_ordinary_messages_are_not_comparisons(self):
        sid = self.studio.chat()
        answer = self.studio.dispatch(sid, "Compare the two characters of my story and tell me who is stronger.")
        self.assertNotIn("comparison_id", answer)
        self.assertEqual(self.studio.call("/comparisons")["comparisons"], [])

    def test_chat_is_refused_while_a_comparison_runs_and_nothing_is_lost(self):
        self.router.delay = .1
        sid = self.studio.chat()
        comparison = self.studio.call("/comparisons", {"models": ["gemory", "vain"], "prompt": "x" * 40, "session_id": sid})["comparison_id"]
        end = time.time() + 20
        while time.time() < end and self.studio.call("/comparisons/" + comparison)["state"] != "running":
            time.sleep(.05)
        code, error = self.studio.error("/chat", {"model": "research", "session_id": sid, "messages": [{"role": "user", "content": "hello there"}]})
        self.assertEqual((code, error["error"]), (409, "comparison_running"))
        before = len(self.messages(sid))
        self.assertEqual(self.studio.error("/write", {"model": "vain", "session_id": sid, "instruction": "write", "lang": "en"})[0], 409)
        self.assertEqual(len(self.messages(sid)), before)
        self.router.delay = 0
        self.studio.wait(comparison)

    def test_the_chosen_model_answers_in_the_chat_and_stays_the_default(self):
        sid = self.studio.chat()
        self.assertIsNone(self.studio.call("/sessions/" + sid)["writer_model"])
        self.assertEqual(self.studio.call(f"/sessions/{sid}/model", {"model_id": "vain"}), {"id": sid, "model_id": "vain"})
        self.assertEqual(self.studio.call("/sessions/" + sid)["writer_model"], "vain")
        self.assertEqual(self.studio.error(f"/sessions/{sid}/model", {"model_id": "gpt"})[0], 400)
        request = urllib.request.Request(self.studio.url + "/api/write", json.dumps({"model": "vain", "session_id": sid, "instruction": "Write two sentences about rain.",
                                                                                      "lang": "en"}).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=20) as response:
            streamed = response.read().decode()
        pieces = [json.loads(line[6:])["choices"][0]["delta"].get("content", "") for line in streamed.splitlines()
                  if line.startswith("data: {") and json.loads(line[6:]).get("choices")]
        self.assertIn("vain wrote a short story", "".join(pieces))
        sent = self.router.requests[-1]
        self.assertEqual(sent["model"], "vain")
        self.assertNotIn("[en][generate]", sent["messages"][0]["content"])         # a register model reads plain text, no template tag
        stored = self.messages(sid)
        self.assertEqual(stored[-1]["meta"], {"model": "vain", "writing": True})
        self.assertEqual(stored[-1]["role"], "assistant")
        self.assertEqual(self.studio.call(f"/sessions/{sid}/model", {"model_id": None})["model_id"], None)
        self.assertEqual(self.studio.call("/sessions/" + sid)["writer_model"], None)
        self.assertEqual(len(stored), 2)                                            # switching the model never touches the history

    def test_the_favourite_is_the_default_of_new_chats_only(self):
        self.assertIsNone(self.studio.call("/models")["default"])
        older = self.studio.chat("older")
        self.assertEqual(self.studio.call("/models/default", {"model_id": "orion"}), {"model_id": "orion"})
        self.assertEqual(self.studio.call("/models")["default"], "orion")
        fresh = self.studio.chat("fresh")
        self.assertEqual(self.studio.call("/sessions/" + fresh)["writer_model"], "orion")
        self.assertIsNone(self.studio.call("/sessions/" + older)["writer_model"])               # chats that exist keep what they had
        self.studio.call(f"/sessions/{fresh}/model", {"model_id": None})
        self.assertIsNone(self.studio.call("/sessions/" + fresh)["writer_model"])               # a chat can still say "automatic"
        self.assertEqual(self.studio.error("/models/default", {"model_id": "gpt"})[0], 400)
        self.studio.call("/models/default", {"model_id": None})
        self.assertIsNone(self.studio.call("/sessions/" + self.studio.chat("third"))["writer_model"])

    def test_a_looping_chat_answer_is_stopped_and_marked(self):
        self.router.text = lambda alias, _payload: "She looked at him.\n" + "\"I'm not talking.\"\n" * 4000
        sid = self.studio.chat()
        request = urllib.request.Request(self.studio.url + "/api/chat", json.dumps({"model": "vain", "session_id": sid,
                                         "messages": [{"role": "user", "content": "Write a scene."}]}).encode(), {"Content-Type": "application/json"})
        urllib.request.urlopen(request, timeout=30).read()
        stored = self.messages(sid)[-1]
        self.assertEqual(stored["role"], "assistant")
        self.assertIn("generation_collapse", stored["meta"])
        self.assertIn("same line", stored["meta"]["generation_collapse"]["reason"])
        self.assertLess(self.router.chunks["vain"], 4000)

    def test_the_human_writing_profiles_keep_their_tag(self):
        sid = self.studio.chat()
        request = urllib.request.Request(self.studio.url + "/api/write", json.dumps({"model": "creative-writing", "session_id": sid,
                                                                                      "instruction": "Write two sentences.", "lang": "en"}).encode(),
                                         {"Content-Type": "application/json"})
        urllib.request.urlopen(request, timeout=20).read()
        self.assertIn("[en][generate]", self.router.requests[-1]["messages"][0]["content"])


class Compaction(unittest.TestCase):
    def test_folder_knowledge_survives_and_the_summary_comes_from_the_chat_model(self):
        router = FakeRouter(ALIASES)
        studio = Studio(router, extra_env={"CREATIVE_STUDIO_CTX_LIMIT": "2000"}).__enter__()
        try:
            canon = "STORY BIBLE: Mara never lies. The bell was stolen in year 412. " * 20
            turns = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"turn {i} " + "detail " * 120} for i in range(20)]
            sid = studio.chat()
            payload = {"model": "vain", "session_id": sid, "messages": [{"role": "system", "content": canon}, *turns]}
            request = urllib.request.Request(studio.url + "/api/chat", json.dumps(payload).encode(), {"Content-Type": "application/json"})
            urllib.request.urlopen(request, timeout=30).read()
            summary, answer = router.requests[-2], router.requests[-1]
            self.assertEqual(summary["model"], "vain")                              # the chat's model summarises, no second model is loaded
            self.assertEqual(router.max_loaded, 1)
            self.assertEqual(answer["model"], "vain")
            self.assertEqual(answer["messages"][0]["content"], canon)               # the story bible is passed on word for word
            self.assertIn("Auto-Compaction bei 85", answer["messages"][1]["content"])
            self.assertEqual(answer["messages"][-1]["content"], turns[-1]["content"])
            self.assertEqual(len(answer["messages"]), 14)                          # canon, marker, the twelve newest turns
        finally:
            studio.__exit__()
            router.close()


def serve_fixture(port):
    """A studio with a fake router for the Firefox test: the studio on ``port``, the router's controls on ``port + 1``."""
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.parse import parse_qs, urlsplit
    router = FakeRouter(ALIASES)
    router.delay = .02

    class Control(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_POST(self):
            url = urlsplit(self.path)
            query = parse_qs(url.query)
            if url.path == "/__test/delay":
                router.delay = float(query["value"][0])
            elif url.path == "/__test/fail":
                router.fail.add(query["alias"][0])
            elif url.path == "/__test/reset":
                router.fail.clear()
                router.delay = .02
            data = json.dumps({"ok": True, "events": len(router.events), "requests": len(router.requests)}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    control = ThreadingHTTPServer(("127.0.0.1", port + 1), Control)
    import threading
    threading.Thread(target=control.serve_forever, daemon=True).start()
    studio = Studio(router, port=port).__enter__()
    print(f"models fixture: studio {studio.url} control http://127.0.0.1:{port + 1}/__test/", flush=True)
    try:
        while studio.process.poll() is None:
            time.sleep(1)
    finally:
        studio.__exit__()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--serve-fixture":
        serve_fixture(int(sys.argv[2]))
    else:
        unittest.main()
