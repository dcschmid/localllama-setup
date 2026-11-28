"""Versions of a sent message.

Editing a message never rewrites anything. The edited text is stored as a new user message whose ``meta.revision`` names the
message it replaces::

    {"group": <id of the first version>, "n": <version number, 1 is the original>, "replaces": <id of the message that was edited>}

The conversation the user sees (and the one a model may use as context) is the *current version*: when a revision is stored, it takes
the place of the visible member of its group and everything that followed that member moves, unchanged, into the earlier version.
Earlier versions keep their own answers, jobs and files. This module only decides which messages belong to the current version; the
browser applies the same rule to draw the transcript and to offer the earlier versions.

The handler of a request names the message being revised in the ``X-Studio-Revises`` header. ``claim`` is called by ``store_message``
for every user message and tags the first one stored while the request is handled, whichever endpoint stores it.

A regenerated answer is a version of the same kind: the request names the answer in ``X-Studio-Regenerates``. The user message of the
prompt stays the only one (the request does not store it again), and ``claim_answer`` tags the first assistant message stored while the
request is handled with ``revision`` (group, number, replaced answer). Everything that followed the replaced answer moves, unchanged,
into the earlier version. An attempt that stores no answer is written to ``regeneration_log``.
"""
import contextlib
import json
import re
import threading
import time
import uuid

ID = re.compile(r"[a-f0-9]{32}")
_scope = threading.local()
_running, _running_lock = set(), threading.Lock()

MIGRATION = """
CREATE TABLE regeneration_log(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL, group_id TEXT NOT NULL, state TEXT NOT NULL, error TEXT, created REAL NOT NULL);
CREATE INDEX regeneration_log_group ON regeneration_log(group_id, created DESC);
"""


def _meta(value):
    if isinstance(value, dict):
        return value
    try:
        loaded = json.loads(value) if value else {}
    except (TypeError, ValueError):
        return {}
    return loaded if isinstance(loaded, dict) else {}


def group_of(row):
    """The group of a message: its own id for the first version, the stored group for a revision."""
    revision = _meta(row["meta"]).get("revision")
    return (revision.get("group") if isinstance(revision, dict) else None) or row["id"]


class Scope:
    """What one request revises or regenerates, and what became of it."""
    def __init__(self, revises, regenerates):
        self.revises = revises if isinstance(revises, str) and ID.fullmatch(revises) else None
        self.regenerates = regenerates if isinstance(regenerates, str) and ID.fullmatch(regenerates) else None
        self.group = self.session = self.error = None
        self.claimed = False


@contextlib.contextmanager
def request(target, regenerates=None):
    """While one request is handled: the next stored user message revises ``target``, the next stored answer regenerates ``regenerates``."""
    scope = _scope.current = Scope(target, regenerates)
    try:
        yield scope
    finally:
        _scope.current = None
        if scope.group:
            end(scope.group)


def current_scope():
    return getattr(_scope, "current", None)


def regenerating():
    """True while the request regenerates an answer: the prompt is already stored and is not stored again."""
    scope = current_scope()
    return bool(scope and scope.regenerates)


def begin(group):
    """Marks the answer slot as being regenerated. False when another request already does it."""
    with _running_lock:
        if group in _running:
            return False
        _running.add(group)
        return True


def end(group):
    with _running_lock:
        _running.discard(group)


def running(group):
    with _running_lock:
        return group in _running


def claim(conn, session_id, meta):
    """Add ``revision`` to the meta of the user message that is about to be stored, if this request revises a message of the chat.

    A header that names no user message of this chat is ignored: the message is then stored as an ordinary new message.
    """
    scope = current_scope()
    target = scope.revises if scope else None
    if not target:
        return meta
    scope.revises = None                       # a request revises with one message
    row = conn.execute("SELECT id,role,meta FROM messages WHERE id=? AND session_id=?", (target, session_id)).fetchone()
    if not row or row["role"] != "user":
        return meta
    return {**(meta or {}), "revision": _next(conn, session_id, row, "user")}


def _next(conn, session_id, row, role):
    group = group_of(row)
    versions = conn.execute("""SELECT count(*) FROM messages WHERE session_id=? AND role=? AND (id=? OR
        CASE WHEN json_valid(meta) THEN json_extract(meta,'$.revision.group') END=?)""", (session_id, role, group, group)).fetchone()[0]
    return {"group": group, "n": versions + 1, "replaces": row["id"]}


def claim_answer(conn, session_id, meta):
    """Tag the first answer stored by a regenerating request as the next version of the answer it replaces."""
    scope = current_scope()
    target = scope.regenerates if scope else None
    if not target or scope.claimed:
        return meta
    row = conn.execute("SELECT id,role,meta FROM messages WHERE id=? AND session_id=?", (target, session_id)).fetchone()
    if not row or row["role"] != "assistant":
        return meta
    scope.claimed = True
    return {**(meta or {}), "revision": _next(conn, session_id, row, "assistant")}


def log_attempt(conn, session_id, message_id, group, state, error=None):
    """The record of an attempt that produced no new version."""
    conn.execute("INSERT INTO regeneration_log(id,session_id,message_id,group_id,state,error,created) VALUES(?,?,?,?,?,?,?)",
                 (uuid.uuid4().hex, session_id, message_id, group, state, (error or "")[:300] or None, time.time()))


def last_failure(conn, group):
    row = conn.execute("SELECT state,error,created FROM regeneration_log WHERE group_id=? ORDER BY created DESC LIMIT 1", (group,)).fetchone()
    return dict(row) if row else None


def current(rows):
    """Split chronological message rows (``id`` and ``meta``) into the current version and the ids of the earlier versions."""
    shown, earlier = [], set()
    for row in rows:
        revision = _meta(row["meta"]).get("revision")
        group = revision.get("group") if isinstance(revision, dict) else None
        if group:
            at = next((i for i, other in enumerate(shown) if group_of(other) == group), None)
            if at is not None:
                earlier.update(other["id"] for other in shown[at:])
                del shown[at:]
        shown.append(row)
    return shown, earlier


def earlier_ids(conn, session_id):
    """Ids of the messages of a chat that belong to an earlier version, so planning and briefs do not mix versions."""
    if not conn.execute("""SELECT 1 FROM messages WHERE session_id=? AND CASE WHEN json_valid(meta)
            THEN json_extract(meta,'$.revision') END IS NOT NULL LIMIT 1""", (session_id,)).fetchone():
        return set()
    rows = conn.execute("SELECT id,meta FROM messages WHERE session_id=? ORDER BY created,rowid", (session_id,)).fetchall()
    return current(rows)[1]
