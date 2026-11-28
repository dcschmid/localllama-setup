#!/usr/bin/env python3
"""Edited messages are stored as versions: nothing is rewritten, jobs of earlier versions stay, planning ignores earlier versions."""
import json
import runpy
import sqlite3
import sys
import unittest
import urllib.request
import uuid
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
import creative_studio_production as production
import creative_studio_revisions as revisions

Fixture = runpy.run_path(str(ROOT / "tests/creative-studio-organizer.py"))["StudioFixture"]


def call(f, path, body=None, revises=None):
    headers = {"Content-Type": "application/json"}
    if revises:
        headers["X-Studio-Revises"] = revises
    request = urllib.request.Request(f.url + "/api" + path, data=json.dumps(body).encode() if body is not None else None, headers=headers)
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)


def say(f, sid, role, text, meta=None, revises=None):
    return call(f, f"/sessions/{sid}/messages", {"role": role, "content": text, "meta": meta or {}}, revises)


def row(identifier, revision=None):
    return {"id": identifier, "meta": {"revision": revision} if revision else {}}


class RuleTests(unittest.TestCase):
    """The rule that decides which messages belong to the current version."""

    def test_a_revision_replaces_its_message_and_everything_after_it(self):
        rows = [row("u1"), row("a1"), row("u2"), row("a2"), row("u1b", {"group": "u1", "n": 2, "replaces": "u1"}), row("a1b")]
        shown, earlier = revisions.current(rows)
        self.assertEqual([r["id"] for r in shown], ["u1b", "a1b"])
        self.assertEqual(earlier, {"u1", "a1", "u2", "a2"})

    def test_a_later_message_keeps_the_messages_before_it(self):
        rows = [row("u1"), row("a1"), row("u2"), row("a2"), row("u2b", {"group": "u2", "n": 2, "replaces": "u2"}), row("a2b")]
        shown, earlier = revisions.current(rows)
        self.assertEqual([r["id"] for r in shown], ["u1", "a1", "u2b", "a2b"])
        self.assertEqual(earlier, {"u2", "a2"})

    def test_a_third_version_replaces_the_second(self):
        rows = [row("u1"), row("a1"), row("u1b", {"group": "u1", "n": 2, "replaces": "u1"}), row("a1b"),
                row("u1c", {"group": "u1", "n": 3, "replaces": "u1b"}), row("a1c")]
        shown, earlier = revisions.current(rows)
        self.assertEqual([r["id"] for r in shown], ["u1c", "a1c"])
        self.assertEqual(earlier, {"u1", "a1", "u1b", "a1b"})

    def test_a_revision_that_grew_from_an_earlier_version_replaces_the_current_one(self):
        rows = [row("u1"), row("a1"), row("u1b", {"group": "u1", "n": 2, "replaces": "u1"}), row("a1b"),
                row("u1c", {"group": "u1", "n": 3, "replaces": "u1"}), row("a1c")]
        shown, earlier = revisions.current(rows)
        self.assertEqual([r["id"] for r in shown], ["u1c", "a1c"])
        self.assertEqual(earlier, {"u1", "a1", "u1b", "a1b"})

    def test_a_revision_without_a_visible_original_is_an_ordinary_message(self):
        shown, earlier = revisions.current([row("x", {"group": "missing", "n": 2, "replaces": "missing"}), row("y")])
        self.assertEqual([r["id"] for r in shown], ["x", "y"])
        self.assertEqual(earlier, set())

    def test_damaged_meta_is_no_revision(self):
        shown, earlier = revisions.current([{"id": "a", "meta": "{broken"}, {"id": "b", "meta": None}, {"id": "c", "meta": '{"revision": 3}'}])
        self.assertEqual([r["id"] for r in shown], ["a", "b", "c"])
        self.assertEqual(earlier, set())


class StoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.f = Fixture().__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.f.__exit__()

    def chat(self):
        return call(self.f, "/sessions", {"title": "Versionen " + uuid.uuid4().hex[:6]})["id"]

    def messages(self, sid):
        return call(self.f, f"/sessions/{sid}/messages")

    def test_an_edit_is_a_new_message_and_the_original_stays_unchanged(self):
        sid = self.chat()
        first = say(self.f, sid, "user", "Schreibe eine Geschichte über Drachen.\n\n- ein Absatz\n- **fett**")
        answer = say(self.f, sid, "assistant", "Hier ist die Geschichte.")
        second = say(self.f, sid, "user", "Schreibe eine Geschichte über Roboter.", revises=first["id"])
        self.assertEqual(second["meta"]["revision"], {"group": first["id"], "n": 2, "replaces": first["id"]})
        third = say(self.f, sid, "user", "Schreibe eine Geschichte über Wale.", revises=second["id"])
        self.assertEqual(third["meta"]["revision"], {"group": first["id"], "n": 3, "replaces": second["id"]})
        stored = {m["id"]: m for m in self.messages(sid)}
        self.assertEqual(set(stored), {first["id"], answer["id"], second["id"], third["id"]})
        self.assertEqual(stored[first["id"]]["content"], "Schreibe eine Geschichte über Drachen.\n\n- ein Absatz\n- **fett**")
        self.assertNotIn("revision", stored[first["id"]]["meta"])
        self.assertEqual(stored[answer["id"]]["content"], "Hier ist die Geschichte.")

    def test_a_revision_can_start_from_any_version_of_the_group(self):
        sid = self.chat()
        first = say(self.f, sid, "user", "eins")
        second = say(self.f, sid, "user", "zwei", revises=first["id"])
        again = say(self.f, sid, "user", "drei", revises=first["id"])       # started from the first version once more
        self.assertEqual((again["meta"]["revision"]["group"], again["meta"]["revision"]["n"]), (first["id"], 3))
        self.assertEqual(second["meta"]["revision"]["n"], 2)

    def test_the_header_revises_one_message_of_one_chat_only(self):
        sid, other = self.chat(), self.chat()
        mine = say(self.f, sid, "user", "meine")
        reply = say(self.f, sid, "assistant", "Antwort")
        foreign = say(self.f, other, "user", "fremde")
        for target in (reply["id"], foreign["id"], "f" * 32, "nicht-gültig", "../etc"):
            with self.subTest(target=target):
                stored = say(self.f, sid, "user", "neu " + target[:6], revises=target)
                self.assertNotIn("revision", stored["meta"])
        self.assertEqual(say(self.f, sid, "assistant", "Zweite Antwort", revises=mine["id"])["meta"], {})

    def test_the_header_applies_to_one_message_per_request(self):
        sid = self.chat()
        first = say(self.f, sid, "user", "eins")
        with closing(sqlite3.connect(self.f.db)) as conn:
            conn.row_factory = sqlite3.Row
            with revisions.request(first["id"]):
                one = revisions.claim(conn, sid, {})
                two = revisions.claim(conn, sid, {})
        self.assertEqual(one["revision"]["group"], first["id"])
        self.assertNotIn("revision", two)

    def test_edits_survive_a_reload_in_the_order_they_were_made(self):
        sid = self.chat()
        a = say(self.f, sid, "user", "A")
        say(self.f, sid, "assistant", "Antwort auf A")
        b = say(self.f, sid, "user", "B")
        say(self.f, sid, "assistant", "Antwort auf B")
        a2 = say(self.f, sid, "user", "A bearbeitet", revises=a["id"])
        say(self.f, sid, "assistant", "Antwort auf A bearbeitet")
        rows = self.messages(sid)
        shown, earlier = revisions.current([{"id": m["id"], "meta": m["meta"]} for m in rows])
        self.assertEqual([m["id"] for m in shown][0], a2["id"])
        self.assertEqual(len(shown), 2)
        self.assertEqual(earlier, {a["id"], rows[1]["id"], b["id"], rows[3]["id"]})

    def test_planning_and_briefs_ignore_earlier_versions(self):
        sid = self.chat()
        first = say(self.f, sid, "user", "Eine Geschichte über Drachen.")
        say(self.f, sid, "assistant", "Drachen-Antwort")
        say(self.f, sid, "user", "Eine Geschichte über Roboter.", revises=first["id"])
        with closing(sqlite3.connect(self.f.db)) as conn:
            conn.row_factory = sqlite3.Row
            texts = [item["text"] for item in production.planning_source(conn, None, sid)["conversation"]]
            ids = revisions.earlier_ids(conn, sid)
        self.assertEqual(texts, ["Eine Geschichte über Roboter."])
        self.assertEqual(len(ids), 2)

    def test_an_edited_prompt_starts_a_separate_job_and_the_old_job_stays(self):
        sid = self.chat()

        def send(text, revises=None):
            return call(self.f, "/chat/dispatch", {"workflow": "chat", "mode": "image", "default_lang": "de", "request_id": uuid.uuid4().hex,
                                                   "session_id": sid, "text": text}, revises)

        old = send("Erstelle ein Bild von einem roten Kart.")
        new = send("Erstelle ein Bild von einem blauen Kart.", revises=self.messages(sid)[0]["id"])
        self.assertTrue(old.get("handled") and new.get("handled"))
        self.assertNotEqual(old["id"], new["id"])
        stored = self.messages(sid)
        users = [m for m in stored if m["role"] == "user"]
        self.assertEqual([m["content"] for m in users], ["Erstelle ein Bild von einem roten Kart.", "Erstelle ein Bild von einem blauen Kart."])
        self.assertEqual(users[1]["meta"]["revision"], {"group": users[0]["id"], "n": 2, "replaces": users[0]["id"]})
        self.assertNotIn("revision", users[0]["meta"])
        jobs = {m["meta"]["job_id"] for m in stored if m["role"] == "assistant" and m["meta"].get("job_id")}
        self.assertEqual(jobs, {old["id"], new["id"]}, "both jobs stay attached to their own version")
        for job in jobs:
            self.assertEqual(call(self.f, "/tasks/" + job)["id"], job)

    def test_sending_the_same_request_again_does_not_start_a_second_job(self):
        sid = self.chat()
        request = {"workflow": "chat", "mode": "image", "default_lang": "de", "request_id": uuid.uuid4().hex, "session_id": sid,
                   "text": "Erstelle ein Bild von einem gelben Kart."}
        first = call(self.f, "/chat/dispatch", request)
        marker = self.messages(sid)[0]["id"]
        again = call(self.f, "/chat/dispatch", request, revises=marker)
        self.assertEqual(first["id"], again["id"])
        self.assertEqual(len(self.messages(sid)), 2, "no second pair of messages")


if __name__ == "__main__":
    unittest.main()
