"""Universal task contract: one status vocabulary for every long-running job of the studio.

Every service stores its jobs in the same ``jobs`` table but with a different payload and result. This module only
*reads* those records (plus the live signals the production worker really observes) and normalises them into one
record. It never invents anything:

* ``status``           one of ``STATUSES``, derived from the stored job state and its stored step data.
* ``step`` / ``next``  step ids that exist in the real workflow. The browser translates the ids into text.
* ``progress``         verified counts of stored artefacts or stored steps, never a percentage that was made up.
                       An image job reports a percentage only if the image service delivered one.
* timestamps           persisted values. ``last_heartbeat_at`` and ``last_progress_at`` exist only where the
                       studio really observes them (the production worker). Elsewhere they are ``None``.
                       ``last_saved_at`` is the time of the last stored change of the job record.
* ``connection_lost``  is a browser-side state. The backend can never see it, so it is not produced here.

The functions are pure. The server passes in rows, the already computed production job and the clock.
"""
import json

STATUSES = ("queued", "waiting_for_resources", "starting", "running", "waiting_for_model", "validating", "auto_fixing",
            "retrying", "paused", "blocked_user", "failed", "partial", "completed", "cancelled")
TERMINAL = frozenset(("completed", "partial", "failed", "cancelled"))
ACTIVE_RAW = frozenset(("queued", "running", "paused", "waiting_gpu", "submitting", "loading", "generating", "pending",
                        "validating", "starting"))
RECENT_SECONDS = 6 * 3600
LIST_LIMIT = 120

PRODUCTION_STATE = {"preparing": "starting", "running": "running", "model_wait": "waiting_for_model", "verifying": "validating",
                    "correcting": "auto_fixing", "retrying": "retrying", "paused": "paused", "needs_decision": "blocked_user",
                    "failed": "failed", "completed": "completed", "incomplete": "partial", "cancelled": "cancelled"}
# A paused production waits for the user, not only for a resume click, when it waits for one of these.
USER_ACTIONS = {"decision": "decision", "plan_decision": "plan_decision", "chapter_approval": "chapter_approval", "art_review": "art_review"}
CHAPTER_STEPS = ("generate", "human_audit", "story_audit", "correction", "final_check", "image", "image_check", "finish")
CONTENT_STEPS = ("project", "writing", "document", "review", "export", "image")
RESEARCH_STAGES = ("plan", "search", "read", "verify", "synthesize")
RESEARCH_ACTIVE = {"plan": "running", "search": "running", "read": "running", "verify": "validating", "synthesize": "waiting_for_model"}
WRITING_ACTIVE = {"planning": "waiting_for_model", "generating": "waiting_for_model", "researching": "running",
                  "validating": "validating", "revising": "auto_fixing", "reviewing": "validating"}
# Steps whose status values mean "the studio is working on it right now".
WORKING = frozenset(("planning", "generating", "researching", "validating", "revising", "reviewing", "running", "loading",
                     "submitting", "queued", "waiting_gpu", "starting"))
RESOURCE_WAIT = frozenset(("gpu_occupied", "gpu_wait_timeout", "image_service_unreachable", "waiting_gpu"))


def loads(text, default):
    try:
        value = json.loads(text) if text else default
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


def blank(row, kind, *, status, title="", service=None):
    """The record every service fills in. ``None`` always means: the studio does not know."""
    return {"id": row["id"], "type": kind, "service": service or row["service"], "title": title, "status": status,
            "raw_state": row["state"], "step": {"id": None, "number": None, "started_at": None}, "next": None, "progress": None,
            "created_at": row["created"], "started_at": row["created"], "updated_at": row["updated"],
            "last_saved_at": row["updated"],
            "finished_at": row["updated"] if status in TERMINAL else None, "last_heartbeat_at": None, "last_progress_at": None,
            "waiting": None, "requires_user_action": False, "action": None, "error": None,
            "retries": {"automatic": 0, "manual": 0}, "health": None, "model": None, "session_id": None, "project_id": None,
            "document_id": None, "steps": [], "facts": {}}


# ---------------------------------------------------------------------------------------------------------------- production
def production_next(monitor):
    """The step after the active one, taken from the stored plan of the chapter (or the next chapter, or the export)."""
    chapters = monitor.get("chapters") or []
    active = next((c for c in chapters if c.get("status") in ("active", "review")), None)
    if active:
        steps = active.get("steps") or {}
        for name in CHAPTER_STEPS:
            if steps.get(name) in ("pending",) and any(steps.get(earlier) in ("running", "paused", "blocked", "failed")
                                                       for earlier in CHAPTER_STEPS[:CHAPTER_STEPS.index(name)]):
                return {"id": name, "number": active["number"]}
        following = next((c for c in chapters if c["number"] > active["number"] and c.get("status") == "pending"), None)
        if following:
            return {"id": "generate", "number": following["number"]}
        return {"id": "export", "number": None}
    pending = next((c for c in chapters if c.get("status") == "pending"), None)
    if pending:
        return {"id": "generate", "number": pending["number"]}
    return None


def from_production(row, job):
    """``job`` is ``production.public_job`` of the row: it already holds the monitor view and the live signals."""
    payload = loads(row["payload"], {})
    monitor = job.get("monitor") or {}
    activity = monitor.get("activity") or {}
    health = monitor.get("health") or {}
    state = monitor.get("state") or "running"
    status = PRODUCTION_STATE.get(state, "running")
    if row["state"] == "queued" and not activity.get("active"):
        # The stored state turns to "running" only with the first checkpoint. While the worker executes this very job, it is not waiting.
        status = "queued"
    if status in ("running", "starting") and job.get("image_waiting") and job.get("image_state") in ("waiting_gpu", "queued"):
        status = "waiting_for_resources"
    awaiting = monitor.get("awaiting")
    kind = "story_production" if payload.get("kind") == "story" else "story_plan"
    task = blank(row, kind, status=status, title=monitor.get("title") or (payload.get("plan") or {}).get("title") or "", service="production")
    number = job.get("number")
    task["step"] = {"id": job.get("phase"), "number": number, "started_at": monitor.get("step_started_at")}
    task["next"] = production_next(monitor) if status not in TERMINAL else None
    counts = monitor.get("counts") or {}
    if counts.get("steps"):
        task["progress"] = {"done": counts["steps"]["done"], "total": counts["steps"]["total"], "unit": "work_steps",
                            "parts": {key: counts[key] for key in ("chapters", "images", "exports") if key in counts}}
    task["started_at"] = monitor.get("created_at") or row["created"]
    task["last_heartbeat_at"] = activity.get("heartbeat_at")
    task["last_progress_at"] = max(activity.get("progress_at") or 0, row["updated"] or 0) or None
    task["health"] = {"level": health.get("level"), "reason": health.get("reason"), "quiet_for": health.get("quiet_for")} if health else None
    if status in ("paused", "blocked_user") and awaiting:
        task["action"] = USER_ACTIONS.get(awaiting) or ("language_retry" if awaiting in ("language_retry", "recheck") else None)
        task["requires_user_action"] = bool(task["action"]) or status == "blocked_user"
    if status == "blocked_user" and not task["action"]:
        task["action"] = "decision"
    if status == "waiting_for_resources":
        task["waiting"] = {"reason": job.get("image_state") or "gpu"}
    elif status == "queued":
        task["waiting"] = {"reason": "worker_busy"}
    elif status == "waiting_for_model":
        request = activity.get("model") or {}
        task["waiting"] = {"reason": request.get("state") or "model_request", "model": request.get("alias")}
    if job.get("error") and status in ("failed", "partial", "paused", "blocked_user"):
        task["error"] = {"code": job["error"], "step": job.get("phase"), "number": number}
    task["retries"] = job.get("retries") or task["retries"]
    task["model"] = (job.get("model") or {}).get("alias")
    task["session_id"], task["project_id"] = payload.get("session_id"), payload.get("project_id")
    task["facts"] = {"chapters_total": monitor.get("planned_chapters"), "language": monitor.get("language"),
                     "length": monitor.get("length")}
    task["steps"] = [{"id": name, "number": c["number"], "status": (c.get("steps") or {}).get(name)}
                     for c in monitor.get("chapters", []) if c.get("status") == "active" for name in CHAPTER_STEPS]
    return task


# ---------------------------------------------------------------------------------------------------------------- content / article
def step_list(steps, order):
    items = [(name, steps[name]) for name in order if name in steps]
    items += [(name, value) for name, value in steps.items() if name not in order and isinstance(value, dict)]
    return items


def from_chat_task(row, image_child=None):
    payload, result = loads(row["payload"], {}), loads(row["result"], {})
    steps = result.get("steps") or {}
    plan = payload.get("plan") or {}
    writing = plan.get("writing") or {}
    content = writing.get("content") or {}
    article = result.get("article") if isinstance(result.get("article"), dict) else None
    kind = "article" if writing.get("kind") == "article" else "content"
    title = (content.get("content_label") and (content["content_label"] + (": " + content["subject"] if content.get("subject") else ""))
             or plan.get("title") or (steps.get("project") or {}).get("name") or "")
    raw = row["state"]
    listed = step_list(steps, CONTENT_STEPS)
    working = next(((name, step) for name, step in listed if step.get("status") in WORKING), None)
    pending = [name for name, step in listed if step.get("status") == "pending"]
    done = [name for name, step in listed if step.get("status") in ("completed", "skipped")]
    if raw == "queued":
        status = "queued"
    elif raw == "running":
        status = "starting"
        if working:
            name, step = working
            status = ("waiting_for_resources" if name == "image" and step["status"] in ("queued", "waiting_gpu") else
                      WRITING_ACTIVE.get(step["status"], "running"))
    elif raw == "paused":
        reason = ((article or {}).get("pause_reason")) or ""
        status = "paused" if reason == "user_requested" else "blocked_user"
    elif raw in ("completed", "partial", "failed", "cancelled"):
        status = raw
    else:
        status = "running"
    task = blank(row, kind, status=status, title=title, service="chat_task")
    task["session_id"], task["project_id"] = payload.get("session_id"), payload.get("project_id") or result.get("project_id")
    task["document_id"] = payload.get("document_id") or (result.get("document_id"))
    task["step"] = {"id": working[0] if working else None, "number": None, "started_at": None}
    if status not in TERMINAL and not (raw == "paused"):
        later = [name for name in pending if name != (working[0] if working else None)]
        task["next"] = {"id": later[0], "number": None} if later else None
    countable = [name for name, step in listed if step.get("status") != "skipped"]
    if countable:
        task["progress"] = {"done": sum(1 for _, step in listed if step.get("status") == "completed"), "total": len(countable), "unit": "steps"}
    if article:
        task["step"]["id"] = "article:" + str(article.get("step") or "")
        sections = len(article.get("sections") or [])
        total = len((article.get("outline") or {}).get("sections") or [])
        if total:
            task["progress"] = {"done": sections, "total": total, "unit": "sections"}
        task["facts"] = {"sources": len([s for s in article.get("sources") or [] if s.get("status") == "retrieved"]),
                         "followups": (article.get("counts") or {}).get("followups", 0)}
        if article.get("waiting_for_resource") and raw == "running":
            task["status"], task["waiting"] = "waiting_for_resources", {"reason": "model"}
        if raw == "paused":
            reason = article.get("pause_reason") or ""
            task["action"] = ("plan_review" if reason == "article_plan_requested" else
                              "resume" if reason == "user_requested" else "quality_review")
            task["requires_user_action"] = reason != "user_requested"
    elif raw == "paused":
        task["requires_user_action"] = True
        task["action"] = "decision"
    task["steps"] = [{"id": name, "status": step.get("status")} for name, step in listed]
    if result.get("error") or any(step.get("error") for _, step in listed):
        failed = next((name for name, step in listed if step.get("error") or step.get("status") == "failed"), None)
        task["error"] = {"code": result.get("error") or (steps.get(failed) or {}).get("error"), "step": failed, "number": None}
    task["model"] = next((step.get("model") for _, step in listed if step.get("model")), None)
    if image_child and task["step"]["id"] == "image":
        task["waiting"] = {"reason": image_child.get("waiting_reason") or image_child.get("status")} if status == "waiting_for_resources" else None
    if status == "waiting_for_model":
        task["waiting"] = {"reason": "model_request", "model": task["model"]}
    task["facts"].update(done=len(done))
    return task


# ---------------------------------------------------------------------------------------------------------------- image
IMAGE_STATUS = {"queued": "queued", "pending": "queued", "waiting_gpu": "waiting_for_resources", "submitting": "starting",
                "loading": "starting", "generating": "running", "running": "running", "validating": "validating",
                "completed": "completed", "failed": "failed", "cancelled": "cancelled"}
IMAGE_STEP = {"queued": "queue", "pending": "queue", "waiting_gpu": "resource_wait", "submitting": "submit", "loading": "model_load",
              "generating": "generate", "running": "generate", "validating": "validate"}


def from_image(row):
    payload, result = loads(row["payload"], {}), loads(row["result"], {})
    request = payload.get("request") or {}
    meta = payload.get("meta") or {}
    status = IMAGE_STATUS.get(row["state"], "running")
    task = blank(row, "image", status=status, title=(meta.get("alt") or result.get("alt") or "")[:140])
    task["session_id"], task["project_id"], task["document_id"] = meta.get("session_id"), meta.get("project_id"), meta.get("document_id")
    task["step"] = {"id": IMAGE_STEP.get(row["state"]), "number": None, "started_at": result.get("started")}
    if status == "queued":
        task["next"] = {"id": "generate", "number": None}
    elif status in ("waiting_for_resources", "starting"):
        task["next"] = {"id": "generate" if status == "starting" else "submit", "number": None}
    progress = result.get("progress")
    if status == "running" and isinstance(progress, (int, float)) and 0 < progress < 1:
        task["progress"] = {"done": round(progress * 100), "total": 100, "unit": "percent"}
    if status == "waiting_for_resources":
        task["waiting"] = {"reason": result.get("waiting_reason") or "gpu_occupied"}
    if status == "failed":
        task["error"] = {"code": result.get("error"), "step": "generate", "number": None}
    task["model"] = request.get("model")
    profile = meta.get("visual_profile") or result.get("visual_profile") or {}
    task["facts"] = {"size": request.get("size"), "profile": profile.get("name"), "preset": request.get("preset"),
                     "image_id": result.get("image_id"), "dimensions": result.get("dimensions")}
    if result.get("started") and status == "running":
        task["started_at"] = row["created"]
    return task


# ---------------------------------------------------------------------------------------------------------------- research
def from_research(row):
    payload, result = loads(row["payload"], {}), loads(row["result"], {})
    stage = payload.get("stage") or "plan"
    raw = row["state"]
    paused = raw == "paused" or (raw == "running" and payload.get("paused"))
    status = ("queued" if raw == "queued" else "paused" if paused else RESEARCH_ACTIVE.get(stage, "running") if raw == "running" else
              raw if raw in TERMINAL else "running")
    task = blank(row, "research", status=status, title=(payload.get("question") or "")[:140])
    task["session_id"], task["project_id"] = payload.get("session_id"), payload.get("project_id")
    task["document_id"] = result.get("document_id")
    task["step"] = {"id": stage if raw in ("running", "paused") else None, "number": (payload.get("done_rounds") or 0) + 1, "started_at": None}
    rounds, done = payload.get("rounds"), payload.get("done_rounds") or 0
    if isinstance(rounds, int) and rounds > 0:
        task["progress"] = {"done": min(done, rounds), "total": rounds, "unit": "rounds"}
    if status not in TERMINAL and not paused and stage in RESEARCH_STAGES:
        index = RESEARCH_STAGES.index(stage)
        if stage == "verify" and isinstance(rounds, int) and done + 1 < rounds:
            task["next"] = {"id": "search", "number": done + 2}
        elif index + 1 < len(RESEARCH_STAGES):
            task["next"] = {"id": RESEARCH_STAGES[index + 1], "number": None}
    task["facts"] = {"sources": len(payload.get("sources") or []), "open": len(payload.get("open") or [])}
    if raw == "failed":
        task["error"] = {"code": result.get("error"), "step": stage, "number": None}
    task["model"] = "deep-research"
    return task


def generic(row):
    """Services without a dedicated mapping stay visible, with exactly what is stored."""
    raw = row["state"]
    status = raw if raw in STATUSES else "running" if raw in ACTIVE_RAW else "failed"
    result = loads(row["result"], {})
    task = blank(row, row["service"], status=status, title=str(result.get("title") or "")[:140])
    if raw == "failed":
        task["error"] = {"code": result.get("error"), "step": None, "number": None}
    return task


def is_standalone_image(row):
    meta = (loads(row["payload"], {}).get("meta") or {})
    return not (meta.get("production") or meta.get("chat_task_id"))


def build(rows, *, production_job, image_child, session_title=None):
    """Normalise rows. ``production_job(row)`` and ``image_child(row)`` come from the server."""
    tasks = []
    for row in rows:
        service = row["service"]
        try:
            if service == "production":
                task = from_production(row, production_job(row))
            elif service == "chat_task":
                task = from_chat_task(row, image_child(row))
            elif service == "image":
                if not is_standalone_image(row):
                    continue
                task = from_image(row)
            elif service == "research":
                task = from_research(row)
            else:
                task = generic(row)
        except Exception as exc:     # one broken record must never hide all other tasks
            task = {**blank(row, service, status="failed"), "error": {"code": "task_unreadable:" + type(exc).__name__, "step": None, "number": None}}
        if session_title and task.get("session_id"):
            task["chat_title"] = session_title(task["session_id"])
        tasks.append(task)
    return tasks


def summary(tasks):
    active = [t for t in tasks if t["status"] not in TERMINAL]
    return {"active": len(active), "running": sum(t["status"] not in ("queued", "waiting_for_resources", "paused", "blocked_user") for t in active),
            "waiting": sum(t["status"] in ("queued", "waiting_for_resources") for t in active),
            "paused": sum(t["status"] == "paused" for t in active),
            "attention": sum(bool(t["requires_user_action"]) for t in active),
            "failed": sum(t["status"] == "failed" for t in tasks)}


def select(conn, now):
    """Rows worth listing: every non-terminal job, plus jobs that ended recently."""
    return conn.execute("""SELECT * FROM jobs WHERE state IN ({}) OR updated>=? ORDER BY created DESC LIMIT ?""".format(
        ",".join("?" * len(ACTIVE_RAW))), (*sorted(ACTIVE_RAW), now - RECENT_SECONDS, LIST_LIMIT)).fetchall()
