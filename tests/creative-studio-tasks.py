#!/usr/bin/env python3
"""Unit tests of the universal task contract (libexec/creative_studio_tasks.py).

The mapping only reads stored job records. These tests build records in the shape the services store and check
that the status, the steps, the progress and the user-action flag follow the stored data and nothing else.
A last test runs every job of the live database (opened read-only) through the contract.
"""
import json
import os
import sqlite3
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_tasks as tasks  # noqa: E402

NOW = 1_800_000_000.0


def row(service, state, payload=None, result=None, *, created=NOW - 600, updated=NOW - 5, ident="a" * 32):
    return {"id": ident, "service": service, "state": state, "payload": json.dumps(payload or {}),
            "result": json.dumps(result) if result is not None else None, "created": created, "updated": updated}


def chapter(number, status, steps):
    return {"number": number, "title": f"K{number}", "status": status, "steps": steps}


def production(state, *, raw="running", chapters=None, awaiting=None, health="ok", activity=None, error=None, image=None, steps=(2, 12)):
    chapters = chapters or [
        chapter(1, "done", dict.fromkeys(tasks.CHAPTER_STEPS, "done")),
        chapter(2, "active", {**dict.fromkeys(tasks.CHAPTER_STEPS, "pending"), "generate": "done", "human_audit": "done", "story_audit": "done",
                              "correction": "running"}),
        chapter(3, "pending", dict.fromkeys(tasks.CHAPTER_STEPS, "pending"))]
    monitor = {"state": state, "awaiting": awaiting, "phase": "reviewed", "step_started_at": NOW - 90, "created_at": NOW - 600,
               "title": "Donner", "language": "de", "planned_chapters": 3, "chapters": chapters, "length": None,
               "counts": {"chapters": {"done": 1, "total": 3}, "images": {"done": 1, "total": 4}, "exports": {"done": 0, "total": 3},
                          "steps": {"done": steps[0], "total": steps[1]}},
               "health": {"level": health, "reason": "recent_progress", "quiet_for": 3}, "activity": activity}
    job = {"id": "a" * 32, "status": raw, "phase": "reviewed", "number": 2, "monitor": monitor, "retries": {"automatic": 1, "manual": 0}}
    if error:
        job["error"] = error
    job.update(image or {})
    return job


class Production(unittest.TestCase):
    def build(self, state, raw="running", **kw):
        job = production(state, raw=raw, **kw)
        return tasks.from_production(row("production", raw, {"kind": "story", "session_id": "s" * 32, "project_id": "p" * 32,
                                                              "plan": {"title": "Donner"}}), job)

    def test_state_vocabulary(self):
        for source, expected in (("preparing", "starting"), ("running", "running"), ("model_wait", "waiting_for_model"), ("verifying", "validating"),
                                 ("correcting", "auto_fixing"), ("retrying", "retrying"), ("paused", "paused"),
                                 ("needs_decision", "blocked_user"), ("failed", "failed"), ("completed", "completed"),
                                 ("incomplete", "partial"), ("cancelled", "cancelled")):
            self.assertEqual(self.build(source, raw="paused" if source == "paused" else "running")["status"], expected, source)

    def test_step_next_and_progress_come_from_the_stored_plan(self):
        task = self.build("correcting")
        self.assertEqual(task["step"], {"id": "reviewed", "number": 2, "started_at": NOW - 90})
        self.assertEqual(task["next"], {"id": "final_check", "number": 2})
        self.assertEqual(task["progress"]["unit"], "work_steps")
        self.assertEqual((task["progress"]["done"], task["progress"]["total"]), (2, 12))
        self.assertEqual(task["progress"]["parts"]["chapters"], {"done": 1, "total": 3})
        self.assertEqual(task["started_at"], NOW - 600)

    def test_last_chapter_points_to_the_export(self):
        chapters = [chapter(1, "done", dict.fromkeys(tasks.CHAPTER_STEPS, "done")),
                    chapter(2, "active", {**dict.fromkeys(tasks.CHAPTER_STEPS, "done"), "finish": "running"})]
        task = self.build("running", chapters=chapters)
        self.assertEqual(task["next"], {"id": "export", "number": None})

    def test_user_decisions_are_flagged(self):
        decision = self.build("needs_decision", raw="paused", awaiting="decision")
        self.assertEqual((decision["status"], decision["requires_user_action"], decision["action"]), ("blocked_user", True, "decision"))
        approval = self.build("paused", raw="paused", awaiting="chapter_approval")
        self.assertTrue(approval["requires_user_action"])
        self.assertEqual(approval["action"], "chapter_approval")
        own_pause = self.build("paused", raw="paused", awaiting="user")
        self.assertEqual((own_pause["status"], own_pause["requires_user_action"]), ("paused", False))

    def test_queued_worker_busy(self):
        task = self.build("preparing", raw="queued", health="waiting")
        self.assertEqual(task["status"], "queued")
        self.assertEqual(task["waiting"]["reason"], "worker_busy")

    def test_a_queued_row_the_worker_is_executing_is_not_waiting(self):
        """The stored state turns to running only with the first checkpoint; the worker's live activity decides until then."""
        task = self.build("model_wait", raw="queued", activity={"active": True, "heartbeat_at": NOW - 1, "progress_at": NOW - 5,
                                                                "model": {"state": "generating", "alias": "orion"}})
        self.assertEqual(task["status"], "waiting_for_model")
        self.assertEqual(task["waiting"], {"reason": "generating", "model": "orion"})

    def test_image_wait_is_a_resource_wait(self):
        task = self.build("running", image={"image_state": "waiting_gpu", "image_waiting": "gpu_occupied"})
        self.assertEqual(task["status"], "waiting_for_resources")
        self.assertEqual(task["waiting"]["reason"], "waiting_gpu")

    def test_model_wait_names_the_slot_state(self):
        activity = {"heartbeat_at": NOW - 1, "progress_at": NOW - 40, "model": {"state": "prefill", "alias": "creative-writing"}}
        task = self.build("model_wait", activity=activity)
        self.assertEqual(task["waiting"], {"reason": "prefill", "model": "creative-writing"})
        self.assertEqual(task["last_heartbeat_at"], NOW - 1)
        self.assertEqual(task["health"]["level"], "ok")

    def test_failure_keeps_code_and_step_but_never_asks_to_wait(self):
        task = self.build("failed", raw="failed", error="story_length_failed")
        self.assertEqual(task["error"], {"code": "story_length_failed", "step": "reviewed", "number": 2})
        self.assertEqual(task["finished_at"], NOW - 5)
        self.assertIsNone(task["next"])

    def test_no_heartbeat_is_invented(self):
        task = self.build("running", activity=None)
        self.assertIsNone(task["last_heartbeat_at"])


class ContentAndArticle(unittest.TestCase):
    PLAN = {"title": "", "writing": {"kind": "content", "content": {"content_label": "Steckbrief", "subject": "Thunderforge"}}}

    def make(self, state, steps, **extra):
        return tasks.from_chat_task(row("chat_task", state, {"session_id": "s" * 32, "plan": self.PLAN}, {"steps": steps, **extra}))

    def test_writing_wait_and_validation(self):
        steps = {"project": {"status": "completed"}, "writing": {"status": "generating", "model": "creative-writing"},
                 "review": {"status": "pending"}, "export": {"status": "pending"}}
        task = self.make("running", steps)
        self.assertEqual(task["status"], "waiting_for_model")
        self.assertEqual(task["title"], "Steckbrief: Thunderforge")
        self.assertEqual(task["step"]["id"], "writing")
        self.assertEqual(task["next"], {"id": "review", "number": None})
        self.assertEqual(task["progress"], {"done": 1, "total": 4, "unit": "steps"})
        steps["writing"]["status"] = "validating"
        self.assertEqual(self.make("running", steps)["status"], "validating")
        steps["writing"]["status"] = "revising"
        self.assertEqual(self.make("running", steps)["status"], "auto_fixing")

    def test_waiting_for_the_image_service(self):
        steps = {"project": {"status": "completed"}, "writing": {"status": "completed"}, "image": {"status": "waiting_gpu"}}
        task = self.make("running", steps)
        self.assertEqual(task["status"], "waiting_for_resources")
        self.assertEqual(task["step"]["id"], "image")

    def test_skipped_steps_do_not_count(self):
        steps = {"project": {"status": "completed"}, "writing": {"status": "completed"}, "review": {"status": "skipped"}}
        self.assertEqual(self.make("completed", steps)["progress"], {"done": 2, "total": 2, "unit": "steps"})

    def test_partial_is_not_completed(self):
        steps = {"project": {"status": "completed"}, "writing": {"status": "completed"}, "image": {"status": "failed", "error": "gpu_occupied"}}
        task = self.make("partial", steps)
        self.assertEqual(task["status"], "partial")
        self.assertEqual(task["error"], {"code": "gpu_occupied", "step": "image", "number": None})

    def test_article_progress_counts_sections_and_pause_reasons(self):
        report = {"step": "FACT_VERIFICATION_REVIEW", "outline": {"sections": [{}, {}, {}, {}]}, "sections": [{}, {}],
                  "sources": [{"status": "retrieved"}, {"status": "failed"}], "counts": {"followups": 2}, "pause_reason": "article_plan_requested"}
        plan = {"writing": {"kind": "article"}, "title": "Artikel"}
        task = tasks.from_chat_task(row("chat_task", "paused", {"plan": plan}, {"steps": {"writing": {"status": "pending"}}, "article": report}))
        self.assertEqual(task["type"], "article")
        self.assertEqual(task["progress"], {"done": 2, "total": 4, "unit": "sections"})
        self.assertEqual((task["status"], task["action"], task["requires_user_action"]), ("blocked_user", "plan_review", True))
        self.assertEqual(task["facts"]["sources"], 1)
        report["pause_reason"] = "user_requested"
        task = tasks.from_chat_task(row("chat_task", "paused", {"plan": plan}, {"steps": {}, "article": report}))
        self.assertEqual((task["status"], task["requires_user_action"]), ("paused", False))

    def test_article_waiting_for_resources(self):
        report = {"step": "WRITE_SECTION", "outline": {"sections": [{}]}, "sections": [], "sources": [], "counts": {}, "waiting_for_resource": True}
        task = tasks.from_chat_task(row("chat_task", "running", {"plan": {"writing": {"kind": "article"}}}, {"steps": {}, "article": report}))
        self.assertEqual(task["status"], "waiting_for_resources")


class Image(unittest.TestCase):
    def make(self, state, result=None):
        return tasks.from_image(row("image", state, {"request": {"model": "moss", "size": "1024x576"},
                                                      "meta": {"session_id": "s" * 32, "alt": "Ein Bild"}}, result))

    def test_states(self):
        for state, expected in (("queued", "queued"), ("waiting_gpu", "waiting_for_resources"), ("submitting", "starting"), ("loading", "starting"),
                                ("generating", "running"), ("completed", "completed"), ("failed", "failed"), ("cancelled", "cancelled")):
            self.assertEqual(self.make(state, {})["status"], expected, state)

    def test_progress_only_when_the_service_reports_it(self):
        self.assertIsNone(self.make("generating", {})["progress"])
        self.assertIsNone(self.make("generating", {"progress": 0})["progress"])
        self.assertEqual(self.make("generating", {"progress": 0.4})["progress"], {"done": 40, "total": 100, "unit": "percent"})
        self.assertIsNone(self.make("completed", {"progress": 1})["progress"])

    def test_resource_wait_reason_and_model(self):
        task = self.make("waiting_gpu", {"waiting_reason": "image_service_unreachable"})
        self.assertEqual(task["waiting"], {"reason": "image_service_unreachable"})
        self.assertEqual((task["model"], task["facts"]["size"]), ("moss", "1024x576"))
        self.assertEqual(task["next"], {"id": "submit", "number": None})

    def test_children_are_not_listed_twice(self):
        child = row("image", "completed", {"meta": {"production": "x"}})
        parent = row("production", "running", {"kind": "story", "plan": {"chapters": []}})
        listed = tasks.build([child, parent], production_job=lambda r: production("running"), image_child=lambda r: None)
        self.assertEqual([t["service"] for t in listed], ["production"])


class Research(unittest.TestCase):
    def make(self, state, **payload):
        return tasks.from_research(row("research", state, {"question": "Frage?", "rounds": 3, "done_rounds": 1, **payload}))

    def test_stage_and_next(self):
        task = self.make("running", stage="read")
        self.assertEqual((task["status"], task["step"]["id"], task["next"]["id"]), ("running", "read", "verify"))
        self.assertEqual(task["progress"], {"done": 1, "total": 3, "unit": "rounds"})
        self.assertEqual(self.make("running", stage="verify")["next"], {"id": "search", "number": 3})
        self.assertEqual(self.make("running", stage="verify", done_rounds=2)["next"], {"id": "synthesize", "number": None})

    def test_synthesis_waits_for_the_model(self):
        self.assertEqual(self.make("running", stage="synthesize")["status"], "waiting_for_model")

    def test_pause_flag_and_state(self):
        self.assertEqual(self.make("running", stage="search", paused=True)["status"], "paused")
        self.assertEqual(self.make("paused", stage="search")["status"], "paused")

    def test_sources_are_counted(self):
        task = self.make("running", stage="read", sources=[{"url": "a"}, {"url": "b"}], open=["x"])
        self.assertEqual(task["facts"], {"sources": 2, "open": 1})


class Listing(unittest.TestCase):
    def test_one_unreadable_record_does_not_hide_the_others(self):
        broken = row("chat_task", "running", {"plan": "not a dict"}, {"steps": []})
        fine = row("research", "running", {"question": "?", "stage": "plan"}, ident="b" * 32)
        listed = tasks.build([broken, fine], production_job=lambda r: {}, image_child=lambda r: None)
        self.assertEqual(len(listed), 2)
        self.assertEqual(listed[1]["status"], "running")

    def test_unknown_services_stay_visible(self):
        task = tasks.build([row("future", "running")], production_job=lambda r: {}, image_child=lambda r: None)[0]
        self.assertEqual((task["service"], task["status"]), ("future", "running"))

    def test_summary_counts_only_active_tasks(self):
        listed = [{"status": "running", "requires_user_action": False}, {"status": "queued", "requires_user_action": False},
                  {"status": "waiting_for_resources", "requires_user_action": False}, {"status": "paused", "requires_user_action": False},
                  {"status": "blocked_user", "requires_user_action": True}, {"status": "completed", "requires_user_action": False},
                  {"status": "failed", "requires_user_action": False}]
        self.assertEqual(tasks.summary(listed), {"active": 5, "running": 1, "waiting": 2, "paused": 1, "attention": 1, "failed": 1})

    def test_every_status_is_in_the_vocabulary(self):
        for state in ("queued", "running", "paused", "completed", "partial", "failed", "cancelled", "waiting_gpu", "loading"):
            for service in ("image", "research", "chat_task"):
                builder = {"image": tasks.from_image, "research": tasks.from_research, "chat_task": tasks.from_chat_task}[service]
                self.assertIn(builder(row(service, state, {}, {}))["status"], tasks.STATUSES, (service, state))


@unittest.skipUnless((Path.home() / ".local/share/creative-studio/studio.sqlite3").exists(), "no live database")
class RealDatabase(unittest.TestCase):
    """Every job of the live database (read-only) must map to a valid task. Needs no running service."""

    def test_live_jobs(self):
        import creative_studio_production as production
        conn = sqlite3.connect(f"file:{Path.home() / '.local/share/creative-studio/studio.sqlite3'}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM jobs").fetchall()
        self.assertTrue(rows)
        now = time.time()
        listed = tasks.build(rows, production_job=lambda r: production.public_job(r, artifacts=None, snapshot=None, bodies=None, now=now),
                             image_child=lambda r: None)
        self.assertGreater(len(listed), 0)
        for task in listed:
            self.assertIn(task["status"], tasks.STATUSES, task["id"])
            self.assertFalse(str(task["error"] or {}).startswith("{'code': 'task_unreadable"), task)
            if task["status"] in tasks.TERMINAL:
                self.assertIsNotNone(task["finished_at"])
            self.assertLessEqual(task["created_at"], task["updated_at"] + 1)
        services = {t["service"] for t in listed}
        self.assertTrue(services <= {"production", "chat_task", "image", "research", "story"}, services)


if __name__ == "__main__":
    os.environ.setdefault("PYTHONHASHSEED", "0")
    unittest.main()
