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
"""
import contextlib
import json
import re
import threading

ID = re.compile(r"[a-f0-9]{32}")
_scope = threading.local()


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


@contextlib.contextmanager
def request(target):
    """While one request is handled: the next stored user message revises ``target`` (a message id from the header)."""
    _scope.target = target if isinstance(target, str) and ID.fullmatch(target) else None
    try:
        yield
    finally:
        _scope.target = None


def claim(conn, session_id, meta):
    """Add ``revision`` to the meta of the user message that is about to be stored, if this request revises a message of the chat.

    A header that names no user message of this chat is ignored: the message is then stored as an ordinary new message.
    """
    target = getattr(_scope, "target", None)
    if not target:
        return meta
    _scope.target = None                       # a request revises with one message
    row = conn.execute("SELECT id,role,meta FROM messages WHERE id=? AND session_id=?", (target, session_id)).fetchone()
    if not row or row["role"] != "user":
        return meta
    group = group_of(row)
    versions = conn.execute("""SELECT count(*) FROM messages WHERE session_id=? AND role='user' AND (id=? OR
        CASE WHEN json_valid(meta) THEN json_extract(meta,'$.revision.group') END=?)""", (session_id, group, group)).fetchone()[0]
    return {**(meta or {}), "revision": {"group": group, "n": versions + 1, "replaces": row["id"]}}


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
