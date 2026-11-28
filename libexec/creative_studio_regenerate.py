"""What can be regenerated: the answer, the prompt it came from, and what a new version would touch.

``describe`` reads the stored messages and jobs of a chat, never the visible text of an answer. For a studio answer it says

* whether a new version may be made now, and if not, why in words the browser can show,
* which stored user message is the prompt (the text that is sent again, unchanged),
* whether the request is a plain chat answer (streamed), or a job (content task, image, research, story planning),
* which scopes exist when the job produced more than text (a picture, a file), so the reader decides what is made again.

The rules protect what exists. A job that has not finished blocks a new version of its slot (one regeneration per slot, no
parallel start), a story production is never restarted from a message (its card offers the single steps), and a version is always a
new message: the answers, pictures, files and documents of earlier versions are never touched.
"""
import creative_studio_revisions as revisions
import creative_studio_tasks as tasks

JOB_KINDS = ("image", "research", "chat-task", "production-job", "story-job")


def _meta(row):
    return revisions._meta(row["meta"])


def _blocked(reason, text, **more):
    return {"allowed": False, "reason": reason, "message": text, **more}


def _job_id(row):
    value = _meta(row).get("job_id")
    return value if isinstance(value, str) and revisions.ID.fullmatch(value) else None


def describe(conn, session_id, message_id, task_of):
    """The regeneration state of one answer. ``task_of(job_id)`` returns the normalised task record of a job or None."""
    rows = conn.execute("SELECT id,role,content,meta FROM messages WHERE session_id=? ORDER BY created,rowid", (session_id,)).fetchall()
    target = next((row for row in rows if row["id"] == message_id), None)
    if not target or target["role"] != "assistant":
        return _blocked("not_an_answer", "Das ist keine Studio-Antwort.")
    group = revisions.group_of(target)
    base = {"message": message_id, "group": group}
    shown, _ = revisions.current(rows)
    ids = [row["id"] for row in shown]
    if message_id not in ids:
        return {**base, **_blocked("not_current", "Nur die aktuelle Version einer Antwort lässt sich neu erstellen. Wechsle zur aktuellen Version.")}
    before = shown[:ids.index(message_id)]
    prompt = next((row for row in reversed(before) if row["role"] == "user"), None)
    if not prompt:
        return {**base, **_blocked("no_prompt", "Zu dieser Antwort gehört keine eigene Anfrage, die sich erneut senden ließe.")}
    base["user_message"] = prompt["id"]
    if revisions.running(group):
        return {**base, **_blocked("regeneration_running", "Für diese Antwort wird gerade schon eine neue Version erstellt.")}
    members = [row for row in rows if row["role"] == "assistant" and revisions.group_of(row) == group]
    # An earlier version of the slot may still have a job that runs: a second version of the same slot waits for it.
    for member in members:
        job = _job_id(member)
        task = task_of(job) if job else None
        if task and task["status"] not in tasks.TERMINAL:
            return {**base, **_blocked("job_running", "Für diese Antwort läuft noch ein Auftrag. Warte, bis er fertig ist; ein Auftrag wird nie abgebrochen, damit eine neue Version entstehen kann.",
                                       job=job, status=task["status"])}
    meta = _meta(target)
    kind = meta.get("kind")
    if not kind:
        if not (target["content"] or "").strip():
            return {**base, **_blocked("empty", "Diese Antwort ist leer.")}
        return {**base, "allowed": True, "kind": "answer", "mode": "stream", "scopes": [], "needs_choice": False,
                "writing": meta.get("model") == "creative-writing", "artifacts": {}}
    if kind not in JOB_KINDS:
        return {**base, **_blocked("no_regeneration", "Zu dieser Meldung gibt es keine neue Version.")}
    job = _job_id(target)
    task = task_of(job) if job else None
    if kind == "story-job":
        return {**base, **_blocked("legacy_job", "Dieser Kapitelauftrag gehört zur älteren Kapitelverwaltung und wird im Kapitel selbst neu geschrieben.")}
    if not task:
        return {**base, **_blocked("job_unknown", "Der Auftrag dieser Antwort ist nicht mehr vorhanden.")}
    base["job"] = job
    kind_of = task["type"]
    if kind_of == "story_production":
        return {**base, **_blocked("production", "Eine Story-Produktion wird nicht von einer Nachricht aus neu gestartet. In ihrer Karte kannst du einzelne Schritte wiederholen, pausieren oder prüfen; alle Kapitel, Texte und Bilder bleiben dabei erhalten.")}
    if kind_of == "article":
        return {**base, **_blocked("article_engine", "Eine Artikelproduktion mit Recherche wird nicht von einer Nachricht aus neu gestartet. Ihre Karte bietet die einzelnen Schritte an.")}
    steps = {step["id"]: step["status"] for step in task.get("steps") or []}
    artifacts = {"document": bool(task.get("document_id")), "image": steps.get("image") == "completed" or kind_of == "image",
                 "export": steps.get("export") == "completed"}
    if kind_of == "content" and "writing" not in steps:
        # A request for a picture only: the picture is the answer, a new version is a new picture and the first one stays.
        return {**base, "allowed": True, "kind": "image", "mode": "job", "scopes": [], "needs_choice": False, "artifacts": artifacts}
    if kind_of == "content":
        extras = [(noun, label) for noun, label, name in (("Bild", "das Bild", "image"), ("Datei", "die Datei", "export"))
                  if name in steps and steps[name] != "skipped"]
        scopes = ([{"id": "text", "label": "Nur den Text neu erstellen", "keeps": [label for _, label in extras]},
                   {"id": "all", "label": "Text, " + " und ".join(noun for noun, _ in extras) + " neu erstellen", "keeps": []}] if extras else [])
        return {**base, "allowed": True, "kind": "task", "mode": "job", "scopes": scopes, "needs_choice": bool(scopes), "artifacts": artifacts}
    if kind_of == "research":
        return {**base, "allowed": True, "kind": "research", "mode": "job", "needs_choice": True, "artifacts": artifacts,
                "scopes": [{"id": "all", "label": "Recherche neu starten", "keeps": ["das bisherige Dossier"]}]}
    if kind_of == "story_plan":
        return {**base, "allowed": True, "kind": "planning", "mode": "job", "scopes": [], "needs_choice": False, "artifacts": artifacts}
    if kind_of == "image":
        return {**base, "allowed": True, "kind": "image", "mode": "job", "scopes": [], "needs_choice": False, "artifacts": artifacts}
    return {**base, **_blocked("no_regeneration", "Dieser Auftrag lässt sich nicht von einer Nachricht aus neu erstellen.")}
