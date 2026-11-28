#!/usr/bin/env python3
"""Regenerating an answer: versions of an answer, what may be regenerated, the protection of what exists."""
import json
import os
import runpy
import socket
import sqlite3
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_regenerate as regenerate
import creative_studio_revisions as revisions
from creative_studio_quality import digest as quality_digest

organizer = runpy.run_path(str(ROOT / "tests/creative-studio-organizer.py"))
Fixture, ImageStub = organizer["StudioFixture"], organizer["ImageStub"]
content = runpy.run_path(str(ROOT / "tests/creative-studio-content.py"))
WorkflowTests = content["WorkflowTests"]


def row(identifier, role="assistant", revision=None, kind=None, job=None, text="x", model=None):
    meta = {k: v for k, v in (("revision", revision), ("kind", kind), ("job_id", job), ("model", model)) if v}
    return {"id": identifier, "role": role, "content": text, "meta": meta}


class RuleTests(unittest.TestCase):
    """The rule that decides which messages belong to the current version holds for answers, too."""

    def test_a_regenerated_answer_replaces_the_answer_and_everything_after_it(self):
        rows = [row("u1", "user"), row("a1"), row("u2", "user"), row("a2"),
                row("a1b", revision={"group": "a1", "n": 2, "replaces": "a1"})]
        shown, earlier = revisions.current([{"id": r["id"], "meta": r["meta"]} for r in rows])
        self.assertEqual([r["id"] for r in shown], ["u1", "a1b"])
        self.assertEqual(earlier, {"a1", "u2", "a2"})

    def test_answer_versions_and_prompt_versions_work_together(self):
        rows = [row("u1", "user"), row("a1"), row("a1b", revision={"group": "a1", "n": 2, "replaces": "a1"}),
                row("u1b", "user", revision={"group": "u1", "n": 2, "replaces": "u1"}), row("a1c")]
        shown, earlier = revisions.current([{"id": r["id"], "meta": r["meta"]} for r in rows])
        self.assertEqual([r["id"] for r in shown], ["u1b", "a1c"])
        self.assertEqual(earlier, {"u1", "a1", "a1b"})

    def test_a_third_version_replaces_the_second_and_keeps_the_prompt(self):
        rows = [row("u", "user"), row("a"), row("b", revision={"group": "a", "n": 2, "replaces": "a"}),
                row("c", revision={"group": "a", "n": 3, "replaces": "b"})]
        shown, earlier = revisions.current([{"id": r["id"], "meta": r["meta"]} for r in rows])
        self.assertEqual([r["id"] for r in shown], ["u", "c"])
        self.assertEqual(earlier, {"a", "b"})


class DescribeTests(unittest.TestCase):
    """What may be regenerated, decided from the stored messages and the state of the job."""

    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE messages(id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, meta TEXT, created REAL)")
        self.tasks, self.clock = {}, 0

    def tearDown(self):
        self.conn.close()

    def add(self, identifier, role, text="x", **meta):
        self.clock += 1
        self.conn.execute("INSERT INTO messages VALUES(?,?,?,?,?,?)", (identifier, "s", role, text, json.dumps(meta), self.clock))

    def task(self, job, type_, status="completed", steps=(), document=None):
        self.tasks[job] = {"id": job, "type": type_, "status": status, "document_id": document,
                           "steps": [{"id": name, "status": state} for name, state in steps]}

    def describe(self, target):
        return regenerate.describe(self.conn, "s", target, self.tasks.get)

    def test_a_plain_answer_is_regenerated_from_the_stored_prompt(self):
        self.add("u", "user", "Wie lang ist die Strecke?")
        self.add("a", "assistant", "Drei Kilometer.", model="research")
        info = self.describe("a")
        self.assertEqual((info["allowed"], info["kind"], info["mode"], info["user_message"], info["needs_choice"]), (True, "answer", "stream", "u", False))
        self.assertFalse(info["writing"])
        self.add("w", "assistant", "Ein Entwurf.", model="creative-writing")
        self.assertTrue(self.describe("w")["writing"])

    def test_only_a_studio_answer_with_a_prompt_and_in_the_current_version(self):
        self.add("a0", "assistant", "Ohne Frage.")
        self.assertEqual(self.describe("a0")["reason"], "no_prompt")
        self.add("u", "user")
        self.assertEqual(self.describe("u")["reason"], "not_an_answer")
        self.assertEqual(self.describe("missing")["reason"], "not_an_answer")
        self.add("a", "assistant", "Eins.", model="research")
        self.add("b", "assistant", "Zwei.", model="research", revision={"group": "a", "n": 2, "replaces": "a"})
        self.assertEqual(self.describe("a")["reason"], "not_current")
        self.assertTrue(self.describe("b")["allowed"])
        self.assertEqual(self.describe("b")["group"], "a")

    def test_an_empty_answer_and_a_marker_without_a_job_have_nothing_to_regenerate(self):
        self.add("u", "user")
        self.add("e", "assistant", "  ", model="research")
        self.assertEqual(self.describe("e")["reason"], "empty")
        self.add("d", "assistant", "Entwurf", kind="document", document_id="d" * 32)
        self.assertEqual(self.describe("d")["reason"], "no_regeneration")

    def test_a_job_that_has_not_finished_blocks_its_slot(self):
        self.add("u", "user")
        job = "1" * 32
        self.add("a", "assistant", "Auftrag", kind="chat-task", job_id=job)
        for status in ("queued", "running", "waiting_for_resources", "paused", "blocked_user"):
            self.task(job, "content", status)
            info = self.describe("a")
            self.assertEqual((info["allowed"], info["reason"], info["status"]), (False, "job_running", status), status)
        self.task(job, "content", "failed")
        self.assertTrue(self.describe("a")["allowed"])

    def test_a_running_job_of_an_earlier_version_blocks_a_new_version_of_the_slot(self):
        self.add("u", "user")
        first, second = "1" * 32, "2" * 32
        self.add("a", "assistant", "Auftrag", kind="chat-task", job_id=first)
        self.add("b", "assistant", "Auftrag", kind="chat-task", job_id=second, revision={"group": "a", "n": 2, "replaces": "a"})
        self.task(first, "content", "running")
        self.task(second, "content", "completed")
        self.assertEqual(self.describe("b")["reason"], "job_running")
        self.task(first, "content", "completed")
        self.assertTrue(self.describe("b")["allowed"])

    def test_a_slot_that_is_being_regenerated_right_now_is_blocked(self):
        self.add("u", "user")
        self.add("a", "assistant", "Text", model="research")
        self.assertTrue(revisions.begin("a"))
        self.addCleanup(revisions.end, "a")
        self.assertEqual(self.describe("a")["reason"], "regeneration_running")
        self.assertFalse(revisions.begin("a"))

    def test_a_story_production_is_never_restarted_from_a_message(self):
        self.add("u", "user")
        job = "3" * 32
        self.add("a", "assistant", "Produktion", kind="production-job", job_id=job)
        for status in ("completed", "partial", "failed", "cancelled"):
            self.task(job, "story_production", status)
            info = self.describe("a")
            self.assertEqual((info["allowed"], info["reason"]), (False, "production"), status)
            self.assertIn("Karte", info["message"])
        self.task(job, "article", "completed")
        self.assertEqual(self.describe("a")["reason"], "article_engine")
        self.add("l", "assistant", "Kapitel", kind="story-job", job_id="4" * 32)
        self.assertEqual(self.describe("l")["reason"], "legacy_job")
        self.add("x", "assistant", "Weg", kind="chat-task", job_id="5" * 32)
        self.assertEqual(self.describe("x")["reason"], "job_unknown")

    def test_a_finished_story_planning_answer_is_regenerated_as_a_new_planning_job(self):
        self.add("u", "user")
        job = "6" * 32
        self.add("a", "assistant", "Planung", kind="production-job", job_id=job)
        self.task(job, "story_plan", "completed")
        info = self.describe("a")
        self.assertEqual((info["allowed"], info["kind"], info["mode"], info["needs_choice"]), (True, "planning", "job", False))

    def test_a_text_job_with_a_picture_and_a_file_offers_the_choice_and_names_what_stays(self):
        self.add("u", "user")
        job = "7" * 32
        self.add("a", "assistant", "Kreativauftrag", kind="chat-task", job_id=job)
        self.task(job, "content", "completed", [("project", "completed"), ("writing", "completed"), ("document", "completed"), ("review", "completed"),
                                                ("export", "completed"), ("image", "completed")], document="d" * 32)
        info = self.describe("a")
        self.assertEqual((info["allowed"], info["kind"], info["needs_choice"]), (True, "task", True))
        self.assertEqual([item["id"] for item in info["scopes"]], ["text", "all"])
        self.assertEqual(info["scopes"][0]["keeps"], ["das Bild", "die Datei"])
        self.assertEqual(info["scopes"][1]["label"], "Text, Bild und Datei neu erstellen")
        self.assertEqual(info["artifacts"], {"document": True, "image": True, "export": True})
        self.task(job, "content", "completed", [("project", "completed"), ("writing", "completed"), ("document", "completed"), ("review", "completed"),
                                                ("image", "skipped")])
        info = self.describe("a")
        self.assertEqual((info["needs_choice"], info["scopes"]), (False, []), "a text-only job is regenerated directly")

    def test_an_image_is_a_new_picture_and_a_research_needs_the_reader_to_confirm(self):
        self.add("u", "user")
        self.add("i", "assistant", "Bild", kind="image", job_id="8" * 32)
        self.task("8" * 32, "image", "completed")
        info = self.describe("i")
        self.assertEqual((info["allowed"], info["kind"], info["needs_choice"]), (True, "image", False))
        self.add("r", "assistant", "Deep Research", kind="research", job_id="9" * 32)
        self.task("9" * 32, "research", "completed")
        info = self.describe("r")
        self.assertEqual((info["allowed"], info["kind"], info["needs_choice"], [s["id"] for s in info["scopes"]]), (True, "research", True, ["all"]))


class ServerTests(unittest.TestCase):
    """Through the real server: nothing is stored twice, nothing is lost, an attempt that fails is recorded."""

    @classmethod
    def setUpClass(cls):
        cls.hold, cls.started, cls.mode = threading.Event(), threading.Event(), {"value": "ok"}
        cls.original = ImageStub.do_POST

        def post(handler):
            if handler.path != "/v1/chat/completions":
                return handler.respond(404, {"error": "not_found"})
            handler.rfile.read(int(handler.headers["Content-Length"]))
            handler.started.set() if hasattr(handler, "started") else None
            cls.started.set()
            if cls.mode["value"] == "error":
                return handler.respond(500, {"error": "boom"})
            if cls.mode["value"] == "hold":
                cls.hold.wait(timeout=10)
            if cls.mode["value"] == "slow":
                handler.send_response(200)
                handler.send_header("Content-Type", "text/event-stream")
                handler.send_header("Transfer-Encoding", "chunked")
                handler.end_headers()
                for index in range(40):
                    frame = ("data: " + json.dumps({"choices": [{"delta": {"content": f"Teil {index} "}}]}) + "\n\n").encode()
                    try:
                        handler.wfile.write(b"%x\r\n" % len(frame) + frame + b"\r\n")
                        handler.wfile.flush()
                    except OSError:
                        return
                    time.sleep(0.1)
                return
            count = cls.counter = getattr(cls, "counter", 0) + 1
            return handler.respond(200, f'data: {{"choices":[{{"delta":{{"content":"Antwort {count} auf die Frage."}}}}]}}\n\ndata: [DONE]\n\n'.encode())

        ImageStub.do_POST = post
        cls.f = Fixture().__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.f.__exit__()
        ImageStub.do_POST = cls.original

    def setUp(self):
        self.mode["value"] = "ok"
        self.hold.clear()
        self.started.clear()

    def call(self, path, body=None, headers=None):
        request = urllib.request.Request(self.f.url + "/api" + path, data=json.dumps(body).encode() if body is not None else None,
                                         headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read()

    def json(self, path, body=None, headers=None):
        status, raw = self.call(path, body, headers)
        return status, json.loads(raw) if raw[:1] in (b"{", b"[") else raw.decode()

    def chat(self):
        return self.json("/sessions", {"title": "Neu " + uuid.uuid4().hex[:6]})[1]["id"]

    def ask(self, sid, text, regenerates=None, **more):
        body = {"model": "research", "session_id": sid, "user_content": text, "messages": [{"role": "user", "content": text}], **more}
        return self.call("/chat", body, {"X-Studio-Regenerates": regenerates} if regenerates else None)

    def messages(self, sid):
        return self.json(f"/sessions/{sid}/messages")[1]

    def test_a_regenerated_answer_is_a_new_version_and_the_prompt_is_not_stored_again(self):
        sid = self.chat()
        self.assertEqual(self.ask(sid, "Nenne eine Idee.")[0], 200)
        first = self.messages(sid)
        self.assertEqual([m["role"] for m in first], ["user", "assistant"])
        status, info = self.json(f"/sessions/{sid}/messages/{first[1]['id']}/regeneration")
        self.assertEqual((status, info["allowed"], info["mode"], info["user_message"]), (200, True, "stream", first[0]["id"]))
        self.assertEqual(self.ask(sid, "Nenne eine Idee.", first[1]["id"])[0], 200)
        stored = self.messages(sid)
        self.assertEqual([m["role"] for m in stored], ["user", "assistant", "assistant"], "the prompt stays the only one")
        self.assertEqual(stored[2]["meta"]["revision"], {"group": first[1]["id"], "n": 2, "replaces": first[1]["id"]})
        self.assertEqual(stored[1]["content"], first[1]["content"], "the first answer is untouched")
        self.assertNotEqual(stored[2]["content"], stored[1]["content"])
        self.assertEqual(self.ask(sid, "Nenne eine Idee.", stored[2]["id"])[0], 200)
        third = self.messages(sid)[3]
        self.assertEqual(third["meta"]["revision"], {"group": first[1]["id"], "n": 3, "replaces": stored[2]["id"]})
        shown, earlier = revisions.current([{"id": m["id"], "meta": m["meta"]} for m in self.messages(sid)])
        self.assertEqual([m["id"] for m in shown], [first[0]["id"], third["id"]])
        self.assertEqual(earlier, {first[1]["id"], stored[2]["id"]})

    def test_later_messages_stay_in_the_branch_of_the_answer_they_followed(self):
        sid = self.chat()
        self.ask(sid, "Erste Frage.")
        self.ask(sid, "Zweite Frage.")
        before = self.messages(sid)
        self.assertEqual(self.ask(sid, "Erste Frage.", before[1]["id"])[0], 200)
        stored = self.messages(sid)
        self.assertEqual([m["content"] for m in stored[:4]], [m["content"] for m in before], "everything that existed is unchanged")
        shown, earlier = revisions.current([{"id": m["id"], "meta": m["meta"]} for m in stored])
        self.assertEqual([m["id"] for m in shown], [before[0]["id"], stored[4]["id"]])
        self.assertEqual(earlier, {before[1]["id"], before[2]["id"], before[3]["id"]}, "the second question and its answer belong to the first version")

    def test_what_may_not_be_regenerated_is_refused_before_anything_is_stored(self):
        sid, other = self.chat(), self.chat()
        self.ask(sid, "Frage.")
        self.ask(other, "Fremde Frage.")
        mine, foreign = self.messages(sid), self.messages(other)
        count = len(mine)
        status, answer = self.json("/chat", {"model": "research", "session_id": sid, "user_content": "x", "messages": [{"role": "user", "content": "x"}]},
                                   {"X-Studio-Regenerates": foreign[1]["id"]})
        self.assertEqual((status, answer["error"]), (404, "regeneration_invalid"))
        status, answer = self.json("/chat", {"model": "research", "session_id": sid, "user_content": "x", "messages": [{"role": "user", "content": "x"}]},
                                   {"X-Studio-Regenerates": mine[0]["id"]})
        self.assertEqual((status, answer["error"], answer["reason"]), (409, "regeneration_blocked", "not_an_answer"))
        self.ask(sid, "Frage.", mine[1]["id"])
        status, answer = self.json("/chat", {"model": "research", "session_id": sid, "user_content": "x", "messages": [{"role": "user", "content": "x"}]},
                                   {"X-Studio-Regenerates": mine[1]["id"]})
        self.assertEqual((status, answer["reason"]), (409, "not_current"), "only the current version is regenerated")
        status, _ = self.json("/chat", {"model": "research", "user_content": "x", "messages": [{"role": "user", "content": "x"}]},
                              {"X-Studio-Regenerates": mine[1]["id"]})
        self.assertEqual(status, 404, "a request without the chat is refused")
        self.assertEqual(len(self.messages(sid)), count + 1, "only the one valid regeneration stored something")

    def test_a_failed_attempt_stores_no_version_keeps_the_answer_and_is_recorded(self):
        sid = self.chat()
        self.ask(sid, "Frage.")
        stored = self.messages(sid)
        self.mode["value"] = "error"
        status, answer = self.json("/chat", {"model": "research", "session_id": sid, "user_content": "Frage.", "messages": [{"role": "user", "content": "Frage."}]},
                                   {"X-Studio-Regenerates": stored[1]["id"]})
        self.assertEqual((status, answer["error"]), (502, "router_unreachable"))
        self.assertEqual(self.messages(sid), stored, "nothing changed")
        with closing(sqlite3.connect(self.f.db)) as conn:
            log = conn.execute("SELECT state,error,message_id,group_id FROM regeneration_log WHERE session_id=?", (sid,)).fetchall()
        self.assertEqual(log, [("failed", "router_unreachable", stored[1]["id"], stored[1]["id"])])
        status, info = self.json(f"/sessions/{sid}/messages/{stored[1]['id']}/regeneration")
        self.assertEqual(info["last_failure"]["error"], "router_unreachable")
        self.mode["value"] = "ok"
        self.assertEqual(self.ask(sid, "Frage.", stored[1]["id"])[0], 200, "a new try is possible")

    def test_two_requests_for_one_slot_make_one_version(self):
        sid = self.chat()
        self.ask(sid, "Frage.")
        target = self.messages(sid)[1]["id"]
        self.mode["value"] = "hold"
        self.started.clear()                  # the first question set it: wait for the regeneration's own request
        results = []
        thread = threading.Thread(target=lambda: results.append(self.ask(sid, "Frage.", target)[0]))
        thread.start()
        self.assertTrue(self.started.wait(10))
        status, answer = self.json("/chat", {"model": "research", "session_id": sid, "user_content": "Frage.", "messages": [{"role": "user", "content": "Frage."}]},
                                   {"X-Studio-Regenerates": target})
        self.assertEqual((status, answer["reason"]), (409, "regeneration_running"))
        status, info = self.json(f"/sessions/{sid}/messages/{target}/regeneration")
        self.assertEqual((info["allowed"], info["reason"]), (False, "regeneration_running"))
        self.hold.set()
        thread.join(15)
        self.assertEqual(results, [200])
        self.assertEqual(len([m for m in self.messages(sid) if m["role"] == "assistant"]), 2)
        self.assertEqual(self.json(f"/sessions/{sid}/messages/{target}/regeneration")[1]["reason"], "not_current")

    def test_stopping_a_regeneration_cancels_it(self):
        sid = self.chat()
        self.ask(sid, "Frage.")
        stored = self.messages(sid)
        self.mode["value"] = "slow"
        body = json.dumps({"model": "research", "session_id": sid, "user_content": "Frage.", "messages": [{"role": "user", "content": "Frage."}]}).encode()
        with closing(socket.create_connection(("127.0.0.1", int(self.f.url.rsplit(":", 1)[1])))) as sock:
            sock.sendall(b"POST /api/chat HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nX-Studio-Regenerates: " + stored[1]["id"].encode()
                         + b"\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body)
            sock.settimeout(10)
            seen = b""
            while b"Teil 1 " not in seen:
                seen += sock.recv(4096)
        deadline = time.time() + 15
        while time.time() < deadline:
            with closing(sqlite3.connect(self.f.db)) as conn:
                log = conn.execute("SELECT state FROM regeneration_log WHERE session_id=?", (sid,)).fetchall()
            if log:
                break
            time.sleep(0.2)
        self.assertEqual(log, [("cancelled",)])
        self.assertEqual(self.messages(sid), stored, "a half answer is not a version")

    def test_a_running_job_blocks_a_second_start_and_nothing_is_stopped(self):
        sid = self.chat()
        request = {"workflow": "chat", "mode": "image", "default_lang": "de", "request_id": uuid.uuid4().hex, "session_id": sid,
                   "text": "Erstelle ein Bild von einem roten Kart."}
        status, started = self.json("/chat/dispatch", request)
        self.assertEqual(status, 202)
        marker = next(m for m in self.messages(sid) if m["meta"].get("job_id"))
        status, info = self.json(f"/sessions/{sid}/messages/{marker['id']}/regeneration")
        self.assertEqual(info["reason"], "job_running")
        status, answer = self.json("/chat/dispatch", {**request, "request_id": uuid.uuid4().hex}, {"X-Studio-Regenerates": marker["id"]})
        self.assertEqual((status, answer["reason"]), (409, "job_running"))
        self.assertEqual(len([m for m in self.messages(sid) if m["meta"].get("job_id")]), 1, "no second job")
        self.assertEqual(self.json("/tasks/" + started["id"])[1]["id"], started["id"])


class ContentRegenerationTests(unittest.TestCase):
    """A text job that also made a picture and a file: the text runs through the whole quality pipeline again, what exists stays."""
    setUp = WorkflowTests.setUp
    upstream = WorkflowTests.upstream
    kinds = WorkflowTests.kinds
    folder_chat = WorkflowTests.folder_chat
    commission = WorkflowTests.commission
    run_task = WorkflowTests.run_task

    def regenerate(self, sid, marker, text, scope, **more):
        task = uuid.uuid4().hex
        with revisions.request(None, marker):
            status, answer = self.handler._dispatch_chat({"workflow": "chat", "mode": "auto", "default_lang": "de", "request_id": task, "session_id": sid,
                                                          "text": text, "regenerate_scope": scope, **more})
        self.assertEqual((status, answer["handled"]), (202, True), answer)
        return task

    def markers(self, sid):
        return [dict(r) for r in self.conn.execute("SELECT id,role,content,meta FROM messages WHERE session_id=? ORDER BY created,rowid", (sid,))]

    def info(self, sid, message):
        return regenerate.describe(self.conn, sid, message, lambda job: self.handler._task_record(self.conn, job))

    def first_run(self, request, name="Riff Racers", **chat):
        _, sid = self.folder_chat(name=name, **chat)
        task = self.commission(sid, request)
        return sid, task, self.run_task(task)

    def test_the_text_is_made_again_with_the_audit_and_the_picture_and_the_file_stay(self):
        sid, first, row = self.first_run(content["REAL"])
        old = json.loads(row["result"])
        old_doc = self.conn.execute("SELECT version,body FROM documents WHERE id=?", (old["document_id"],)).fetchone()
        marker = next(m for m in self.markers(sid) if m["role"] == "assistant")
        info = self.info(sid, marker["id"])
        self.assertEqual((info["allowed"], info["kind"], [s["id"] for s in info["scopes"]]), (True, "task", ["text", "all"]))
        self.assertEqual(info["scopes"][0]["keeps"], ["das Bild", "die Datei"])
        self.assertEqual(info["artifacts"], {"document": True, "image": True, "export": True})
        calls = len(self.calls)
        again = self.run_task(self.regenerate(sid, marker["id"], content["REAL"], "text"))
        new = json.loads(again["result"])
        self.assertEqual(again["state"], "completed", new)
        self.assertNotEqual(again["id"], first)
        self.assertEqual({key: step["status"] for key, step in new["steps"].items()}, {"project": "completed", "writing": "completed",
                                                                                          "document": "completed", "review": "completed"},
                         "no new picture and no new file")
        self.assertNotIn("image_job_id", new)
        # the audit ran again, on the new text, and its correction is stored
        self.assertEqual(self.kinds()[-5:], ["proofread", "audit", "fix", "proofread", "audit"])
        self.assertGreater(len(self.calls), calls)
        document = self.conn.execute("SELECT version,body FROM documents WHERE id=?", (new["document_id"],)).fetchone()
        self.assertEqual((document["version"], document["body"]), (2, content["FINAL"]))
        self.assertEqual(new["steps"]["review"]["corrections"], 1)
        self.assertEqual(new["quality"]["final"]["sha256_after"], quality_digest(document["body"]))
        # what the first job made is exactly as it was
        self.assertNotEqual(new["document_id"], old["document_id"])
        self.assertEqual(tuple(self.conn.execute("SELECT version,body FROM documents WHERE id=?", (old["document_id"],)).fetchone()), tuple(old_doc))
        kept = self.conn.execute("SELECT state,result FROM jobs WHERE id=?", (first,)).fetchone()
        self.assertEqual((kept["state"], kept["result"]), (row["state"], row["result"]))
        name = old["steps"]["export"]["files"][0]["name"]
        status, data, _, _ = self.handler._get(["chat", "tasks", first, "files", name])
        self.assertEqual((status, data.decode()), (200, content["FINAL"] + "\n"))
        # the messages: one prompt, two versions of the answer
        stored = self.markers(sid)
        self.assertEqual([m["role"] for m in stored], ["user", "assistant", "assistant"])
        self.assertEqual(json.loads(stored[2]["meta"])["revision"], {"group": marker["id"], "n": 2, "replaces": marker["id"]})
        self.assertEqual(json.loads(stored[2]["meta"])["job_id"], again["id"])

    def test_the_whole_commission_is_made_again_only_when_the_reader_chooses_it(self):
        sid, first, row = self.first_run(content["REAL"])
        marker = next(m for m in self.markers(sid) if m["role"] == "assistant")
        again = self.run_task(self.regenerate(sid, marker["id"], content["REAL"], "all"))
        new = json.loads(again["result"])
        self.assertEqual(again["state"], "completed", new)
        self.assertEqual({key: new["steps"][key]["status"] for key in ("document", "review", "export", "image")}, dict.fromkeys(("document", "review", "export", "image"), "completed"))
        self.assertNotEqual(new["image_job_id"], json.loads(row["result"])["image_job_id"], "a new picture, the first one is not replaced")
        self.assertNotEqual(new["steps"]["export"]["files"][0]["name"] and again["id"], first)
        self.assertEqual(self.conn.execute("SELECT count(*) FROM jobs WHERE service='image'").fetchone()[0], 2)

    def test_an_english_commission_is_made_again_in_english_through_the_same_pipeline(self):
        _, sid = self.folder_chat(name="Nordlicht Appliances", knowledge_entries=False, visual_profile=False)
        folder = self.conn.execute("SELECT folder_id FROM sessions WHERE id=?", (sid,)).fetchone()[0]
        content["knowledge"].mutate(self.conn, folder, {"action": "add", "category": "product", "title": "Brewmaster K2", "status": "confirmed",
                                                        "content": "The Brewmaster K2 is a compact espresso machine. Heat-up time is 25 seconds."})
        self.conn.commit()
        self.draft, self.filler = content["EN_DRAFT"], content["EN_FILLER"]
        row = self.run_task(self.commission(sid, content["EN_REQUEST"]))
        self.assertEqual(row["state"], "completed")
        marker = next(m for m in self.markers(sid) if m["role"] == "assistant")
        info = self.info(sid, marker["id"])
        self.assertEqual((info["allowed"], info["needs_choice"], info["scopes"][0]["keeps"]), (True, True, ["die Datei"]), "the file is named, the reader chooses")
        calls = len(self.calls)
        again = self.run_task(self.regenerate(sid, marker["id"], content["EN_REQUEST"], "text"))
        new = json.loads(again["result"])
        self.assertEqual(again["state"], "completed", new)
        self.assertEqual(new["requirements"]["language"], "en")
        self.assertEqual(new["quality"]["language"], "en-US")
        document = self.conn.execute("SELECT version,body FROM documents WHERE id=?", (new["document_id"],)).fetchone()
        self.assertEqual((document["version"], document["body"]), (2, content["EN_FINAL"]))
        self.assertEqual(new["steps"]["review"]["summary"]["corrected"], 1)
        self.assertNotIn("export", new["steps"], "the text only: no second file")
        tags = {call["messages"][-1]["content"].split("\n", 1)[0] for call in self.calls[calls:] if call["model"] == "human-audit"}
        self.assertEqual(tags, {"[en][rewrite][editorial]"})

    def test_a_job_that_runs_blocks_a_new_version_and_a_finished_one_does_not(self):
        sid, first, row = self.first_run(content["REAL"])
        marker = next(m for m in self.markers(sid) if m["role"] == "assistant")
        with self.conn:
            self.conn.execute("UPDATE jobs SET state='running' WHERE id=?", (first,))
        info = self.info(sid, marker["id"])
        self.assertEqual((info["allowed"], info["reason"]), (False, "job_running"))
        self.assertEqual(self.conn.execute("SELECT state FROM jobs WHERE id=?", (first,)).fetchone()[0], "running", "reading the state changes nothing")


if __name__ == "__main__":
    unittest.main()
