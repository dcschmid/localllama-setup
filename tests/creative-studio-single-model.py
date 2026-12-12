#!/usr/bin/env python3
"""Single-model operation: Qwen4 Unbound serves every role under one router preset with aliases.

    python3 tests/creative-studio-single-model.py [-v]

The studio runs as a real subprocess against ``FakeRouter``; the real model is covered by the runs in docs/QWEN4-UNBOUND.md.
"""
import importlib.util
import json
import os
import sqlite3
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "libexec"))
sys.path.insert(0, str(ROOT / "tests"))
os.environ.pop("CREATIVE_STUDIO_ACTIVE_MODELS", None)
import creative_studio_models as cm                         # noqa: E402
from creative_studio_router_fake import FakeRouter          # noqa: E402

spec = importlib.util.spec_from_file_location("models_harness", ROOT / "tests/creative-studio-models.py")
harness = importlib.util.module_from_spec(spec)
os.environ["CREATIVE_STUDIO_ACTIVE_MODELS"] = "unbound"
saved = os.environ["CREATIVE_STUDIO_ACTIVE_MODELS"]
spec.loader.exec_module(harness)                            # reuses the real-process fixture of the comparison tests
os.environ["CREATIVE_STUDIO_ACTIVE_MODELS"] = saved

ROLES = ["research", "deep-research", "creative-writing", "human-writing", "human-rewrite", "human-audit", "research-code", "story"]


def router():
    return FakeRouter(["qwen4-unbound"], names={"qwen4-unbound": ROLES})


class Register(unittest.TestCase):
    def test_only_unbound_is_active_and_old_choices_resolve_to_it(self):
        self.assertEqual([item["id"] for item in cm.REGISTER], ["unbound"])
        self.assertEqual({item["id"] for item in cm.RETIRED}, {"hauhau", "gemory", "vain", "vesper", "orion"})
        for old in ("hauhau", "gemory", "vain", "vesper", "orion"):
            self.assertEqual(cm.resolve_alias(old), "qwen4-unbound")
        self.assertIsNone(cm.resolve_alias("nonsense"))

    def test_router_aliases_share_one_instance(self):
        listed = {"data": [{"id": "qwen4-unbound", "aliases": ["research"], "status": {"value": "loaded", "args": []}}]}
        state = cm.router_state(lambda *_a, **_k: (200, listed), "http://router")
        self.assertEqual(state["research"]["instance"], "qwen4-unbound")
        self.assertIs(state["research"], state["qwen4-unbound"])

    def test_both_shards_are_required(self):
        import tempfile
        with tempfile.TemporaryDirectory() as folder:
            files = cm.Files(folder, Path(folder) / "checks.json")
            model = cm.BY_ID["unbound"]
            with open(Path(folder) / model["file"], "wb") as handle:
                handle.truncate(model["size"])
            self.assertFalse(files.status(model)["complete"])
            with open(Path(folder) / model["shards"][0]["file"], "wb") as handle:
                handle.truncate(model["shards"][0]["size"])
            self.assertTrue(files.status(model)["complete"])


class Studio(unittest.TestCase):
    def setUp(self):
        self.router = router()
        self.addCleanup(self.router.close)

    def test_one_model_in_the_picker_and_old_ids_are_not_selectable(self):
        with harness.Studio(self.router) as studio:
            found = studio.call("/models")
            self.assertEqual([m["id"] for m in found["models"]], ["unbound"])
            self.assertEqual(found["models"][0]["name"], "Qwen4 Unbound – Research & Creative Writing")
            self.assertEqual(len(found["retired"]), 5)
            self.assertTrue(found["models"][0]["router"]["context_ok"])
            session = studio.chat()
            self.assertEqual(studio.error(f"/sessions/{session}/model", {"model_id": "orion"}), (400, {"error": "model_unknown"}))
            self.assertEqual(studio.error("/comparisons", {"models": ["vain", "orion"], "prompt": "Write a scene about a race."})[1],
                             {"error": "comparison_models_invalid"})

    def test_a_comparison_request_loads_nothing(self):
        with harness.Studio(self.router) as studio:
            session = studio.chat()
            answer = studio.dispatch(session, "Compare all five models using this story prompt: a courier crosses a flooded city at night.")
            self.assertEqual(answer["status"], "comparison_unavailable")
            self.assertEqual(self.router.events, [])
            self.assertEqual(studio.call("/comparisons")["comparisons"], [])

    def test_roles_keep_their_writing_settings_and_never_switch_models(self):
        with harness.Studio(self.router) as studio:
            session = studio.chat()
            database = next(Path(studio.temp.name).rglob("studio.sqlite3"))
            with sqlite3.connect(database) as conn:
                conn.execute("UPDATE sessions SET writer_model='orion' WHERE id=?", (session,))
            for model in ("research", "creative-writing", "qwen4-unbound"):
                self.stream(studio, "/chat", {"model": model, "session_id": session, "messages": [{"role": "user", "content": "Hello"}]})
            research, writing, direct = self.router.requests
            self.assertNotIn("chat_template_kwargs", research)
            self.assertEqual(writing["chat_template_kwargs"],
                             {"enable_thinking": False, "writing_mode": "generate", "writing_genre": "fiction"})
            self.assertEqual(direct["model"], "qwen4-unbound")
            self.assertEqual([event for event in self.router.events], [("load", "qwen4-unbound")])
            with sqlite3.connect(database) as conn:
                self.assertEqual(conn.execute("SELECT writer_model FROM sessions WHERE id=?", (session,)).fetchone()[0], "orion")

    def stream(self, studio, path, body):
        import urllib.request
        request = urllib.request.Request(studio.url + "/api" + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()


if __name__ == "__main__":
    unittest.main()
