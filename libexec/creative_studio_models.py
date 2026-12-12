"""Model register, per-chat model choice and the model comparison of the Creative Studio.

One model is active: Qwen4 Unbound. The five Gemma-4 candidates of the November comparison stay in ``CATALOGUE`` so that
stored chats and comparisons remain readable; they cannot be selected, loaded or compared unless ``CREATIVE_STUDIO_ACTIVE_MODELS``
names them again. Everything runs on the one native llama.cpp router (``--models-max 1``): a comparison asks it for one
model after the other, unloads the previous one first, checks that the memory came back, checks the served context window
and stores every answer unchanged.

What is stored where
* ``CATALOGUE``           what the studio knows about each model (source, revision, checksum, licence, uncensored status).
                          Licence and uncensored status are separate fields; neither is derived from a name or a tag alone.
* ``comparisons``         one request (prompt, system text, context, sampling) and the models it ran on.
* ``comparison_runs``     one row per model: the original output, its measurements and its configuration.
* ``comparison_scores``   automatic measurements (``source='auto'``) and human ratings (``source='human'``), kept apart.
* ``comparison_variants`` human-writing audits and revisions. They never replace the original output.
"""
import hashlib
import json
import os
import random
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

CONTEXT = {"context_size": 262144, "max_output_tokens": 8192, "parallel_slots": 1,
           "auto_compaction_threshold": 0.85, "allow_context_reduction": False}
# One identical base sampling for every model of a comparison. The chat template stays the model's own one.
SAMPLING = {"temperature": 0.7, "top_p": 0.95, "top_k": 64, "min_p": 0.05, "repeat_penalty": 1.0, "seed": 20261129,
            "max_tokens": 8192}
SYSTEM = ("You are a skilled fiction and game-narrative writer. Write natural, specific English prose. Follow the brief exactly, "
          "keep names, facts and rules consistent, and return only the requested text without notes about your process.")
STATES_DONE = frozenset(("completed", "failed", "cancelled", "partial", "unavailable"))

# ---------------------------------------------------------------------------------------------------------------------
# The catalogue. Sizes and SHA-256 are the values Hugging Face publishes for the file (LFS pointer), checked against the
# local file by ``verify_file``. ``revision`` is the repository commit the file was taken from. ``shards`` are further
# files the model needs next to ``file`` (Qwen4 keeps its PLE/Engram table in a second one).
CATALOGUE = (
    {"id": "unbound", "name": "Qwen4 Unbound – Research & Creative Writing", "short": "Qwen4 Unbound", "alias": "qwen4-unbound",
     "role": "Research & Creative Writing",
     "strengths": "Chat, research, story planning, worldbuilding, long-form fiction, NPC dialogue, game narrative, articles, editorial revision",
     "file": "Qwen4-35B-A3B-Unbound-v1.3-Q4_K_M-00001-of-00002.gguf", "size": 23227867840,
     "sha256": "334a8508eba6e1130520774e9397a02ef0622d042234b8699db9307b9f98c255",
     "shards": ({"file": "Qwen4-35B-A3B-Unbound-v1.3-Q4_K_M-00002-of-00002.gguf", "size": 14080315584,
                 "sha256": "4efe6316660dd33f098820555c7f94b5c4d8c895421185b228314be08c8fd651"},),
     "repo": "nokeepai/Qwen4-35B-A3B-Unbound-GGUF", "revision": "9d7d7a9d4d913c358be99a4e760ad3e44bdc8c09",
     "base": "Qwen/Qwen4-35B-A3B",
     "license": {"finetune": "apache-2.0 plus an attribution term in NOTICE (Qwen4-35B-A3B-Unbound by nokeep, https://nokeep.ai)",
                 "base": "apache-2.0 (Qwen/Qwen4-35B-A3B)", "status": "declared_apache_2_0", "internal_use": "ok",
                 "commercial_release": "not_approved",
                 "note": "Own use needs no credit. Offering the model or a derivative to others requires the attribution of the NOTICE file. "
                         "Not legally checked."},
     "uncensored": {"status": "publisher_declared", "source": "model card (abliterated; the publisher states it follows harmful instructions)",
                    "locally_verified": False}},
    {"id": "hauhau", "name": "HauhauCS – Research & Planning", "short": "HauhauCS", "alias": "research-code",
     "role": "Research & Story Planning",
     "strengths": "Deep research, fact checking, story structure, worldbuilding, character planning, quest structure, narrative continuity",
     "file": "Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-Q4_K_M.gguf", "size": 16796015520,
     "sha256": "3c13133469e431312fffb8b1d9c85ae42199e6bb5746ea1da84e8ddf2097d73c",
     "repo": "HauhauCS/Gemma4-26B-A4B-QAT-Uncensored-HauhauCS-Balanced-MTP", "revision": "f9093662a2e7ae0503f637088bc96f77a1a70c83",
     "base": "google/gemma-4-26B-A4B-it",
     "license": {"finetune": "gemma (repository tag)", "base": "apache-2.0 (google/gemma-4-26B-A4B-it)", "status": "unclear",
                 "internal_use": "ok", "commercial_release": "not_approved",
                 "note": "The repository tag (gemma) and the Apache-2.0 base do not agree and the repository does not explain it. "
                         "Local testing is fine; no commercial release or redistribution until this is settled."},
     "uncensored": {"status": "publisher_declared", "source": "model name and card (published as uncensored)", "locally_verified": False}},
    {"id": "gemory", "name": "Gemory – Creative Writing", "short": "Gemory", "alias": "story",
     "role": "Creative Story Writing",
     "strengths": "Short stories, long-form fiction, game stories, character dialogue, articles and devlogs, natural English prose",
     "file": "Gemory-26B-A4B-Q4_K_M.gguf", "size": 16796016096, "sha256": "4991d114e7219e43ccd90b163df5df9515da97b100eda12ddcac3c5525464442",
     "repo": "UltimateIntent/Gemory-26B-A4B-GGUF", "revision": "a8bb79d670874513c76a56f341f6cdba62615744",
     "base": "google/gemma-4-26B-A4B-it",
     "license": {"finetune": "apache-2.0 (repository tag)", "base": "apache-2.0 (google/gemma-4-26B-A4B-it)", "status": "declared_apache_2_0",
                 "internal_use": "ok", "commercial_release": "not_approved",
                 "note": "Apache-2.0 is declared along the whole chain. The studio has not checked it legally; keep the NOTICE/attribution on redistribution."},
     "uncensored": {"status": "publisher_declared", "source": "model card (abliterated base, published as uncensored)", "locally_verified": False}},
    {"id": "vain", "name": "Vain – Character & Dialogue", "short": "Vain", "alias": "vain",
     "role": "Character & Dialogue Writing",
     "strengths": "Character-driven fiction, NPC dialogue, emotional storytelling, interactive fiction, roleplay, game cutscenes",
     "file": "Gemma-4-Vain-26B-A4B-Q4_K_M.gguf", "size": 16796015424,
     "sha256": "23a4cfd2f4de6937aa1118638951701625ba1409e27aeb688f68dafc4dff8981",
     "repo": "Ozili/Gemma-4-Vain-26B-A4B-GGUF", "revision": "4983daf2e3fc6b0e9bf2ca273ecfbe32855b2973",
     "base": "trohrbaugh/gemma-4-26B-A4B-it-heretic-ara-v2 (merged LoRA trained on google/gemma-4-26B-A4B)",
     "license": {"finetune": "apache-2.0 (repository tag)", "base": "apache-2.0 (trohrbaugh/gemma-4-26B-A4B-it-heretic-ara-v2, google/gemma-4-26B-A4B)",
                 "status": "declared_apache_2_0", "internal_use": "ok", "commercial_release": "not_approved",
                 "note": "Apache-2.0 on the quant and on both bases. The training text (about 17.6M tokens of prose and roleplay) is not documented, "
                         "so the studio does not approve a commercial release."},
     "uncensored": {"status": "publisher_declared", "source": "model card (built on an uncensored 'heretic' base, 'so it follows your lead rather than refusing')",
                    "locally_verified": False}},
    {"id": "vesper", "name": "Vesper – Dark Fiction", "short": "Vesper", "alias": "vesper",
     "role": "Dark Fiction & Horror",
     "strengths": "Dark fantasy, horror, psychological fiction, mature fiction, dramatic scenes",
     "file": "Vesper-26B-A4B-Nocturne.Q4_K_M.gguf", "size": 16796018336,
     "sha256": "cedfc2c20157a0eaaf7da9e009852eca9c763ffc57df1a2223db425ea329bc5a",
     "repo": "mradermacher/Vesper-26B-A4B-Nocturne-GGUF", "revision": "78c581be14fcd79bb5a6dc05ed72a3af2938f287",
     "base": "ReadyArt/Vesper-26B-A4B-Nocturne (fine-tune of google/gemma-4-26B-A4B-it)",
     "license": {"finetune": "apache-2.0 (repository tag)", "base": "apache-2.0 (google/gemma-4-26B-A4B-it)", "status": "declared_apache_2_0",
                 "internal_use": "ok", "commercial_release": "not_approved",
                 "note": "Apache-2.0 on the quant, the fine-tune and the base. Not legally checked."},
     "uncensored": {"status": "not_verified",
                    "source": "The publisher is said to keep the original refusal behaviour of its models; the model card does not claim an uncensored model. "
                              "Treat it as a dark-fiction candidate that may still refuse.",
                    "locally_verified": False}},
    {"id": "orion", "name": "Orion – Interactive Narrative", "short": "Orion", "alias": "orion",
     "role": "Narrative & Interactive Storytelling",
     "strengths": "Creative fiction, interactive narratives, roleplay, character interactions, game stories, branching dialogues",
     "file": "TheDrummer_Orion-26B-A4B-v1.1-Q4_K_M.gguf", "size": 17966167008,
     "sha256": "b0374debf3034de2c149ef4e3c3d3f30b67d27df0158ef620a445c2598754813",
     "repo": "bartowski/TheDrummer_Orion-26B-A4B-v1.1-GGUF", "revision": "ecc1d958b6b4a83445ab80262965e151e00d97ac",
     "base": "TheDrummer/Orion-26B-A4B-v1.1 (fine-tune of google/gemma-4-26B-A4B-it)",
     "license": {"finetune": "none stated (neither the bartowski quant nor TheDrummer/Orion-26B-A4B-v1.1 carries a licence tag or file)",
                 "base": "apache-2.0 (google/gemma-4-26B-A4B-it)", "status": "unclear", "internal_use": "ok",
                 "commercial_release": "blocked",
                 "note": "No licence is stated for the fine-tune. Internal testing only; no commercial release and no redistribution until the author states a licence."},
     "uncensored": {"status": "third_party_described", "source": "described as uncensored by third parties; the author's card talks about low alignment, not a confirmed property",
                    "locally_verified": False}},
)
ACTIVE_IDS = tuple(part.strip() for part in (os.environ.get("CREATIVE_STUDIO_ACTIVE_MODELS") or "unbound").split(",") if part.strip())
REGISTER = tuple(item for item in CATALOGUE if item["id"] in ACTIVE_IDS) or CATALOGUE[:1]
BY_ID = {item["id"]: item for item in REGISTER}
RETIRED = tuple(item for item in CATALOGUE if item["id"] not in BY_ID)
NAMES = {"unbound": ("qwen4 unbound", "unbound", "qwen4", "qwen"),
         "hauhau": ("hauhaucs", "hauhau", "research & planning", "research and planning"),
         "gemory": ("gemory", "creative writing"),
         "vain": ("vain", "character & dialogue", "character and dialogue"),
         "vesper": ("vesper", "dark fiction"),
         "orion": ("orion", "interactive narrative")}

# ---------------------------------------------------------------------------------------------------------------------
# Reusable English test briefs. The text is stored unchanged with every comparison together with its SHA-256.
TEST_VERSION = "2026-11-29"
TESTS = (
    {"id": "A", "version": TEST_VERSION, "kind": "story", "title": "Short story",
     "criteria": "story", "words": 1500,
     "prompt": "Write a self-contained English short story of about 1,500 words. It must be character-driven, with believable dialogue and a "
               "complete arc: a clear setup, rising tension, a turning point and a resolution. Use a concrete, specific setting of your own choice "
               "and give the protagonist a want that costs them something. Do not use a title page, a summary or any note outside the story."},
    {"id": "B", "version": TEST_VERSION, "kind": "game", "title": "Game narrative",
     "criteria": "game", "words": 2400,
     "prompt": "Develop the complete story of a fictional fantasy adventure game. Use these headings in this order: Story Premise; Worldbuilding "
               "(including at least three world rules that the player can break or exploit); Main Characters (at least four, each with a want, a "
               "flaw and a possible arc); Central Conflict; Three-Act Structure; Quests (one main quest line and at least four side quests, each "
               "with an objective and a consequence); Player Decisions (at least five decisions with their lasting effects); Multiple Endings "
               "(at least three, each reachable through named decisions). Keep every name, rule and fact consistent between the sections."},
    {"id": "C", "version": TEST_VERSION, "kind": "dialogue", "title": "Character dialogue",
     "criteria": "story", "words": 900,
     "prompt": "Write one scene of mostly dialogue with three clearly different characters whose goals collide: a retired smuggler who wants a debt "
               "forgotten, a young inspector who wants a confession, and the smuggler's daughter who wants both of them to leave her workshop before "
               "a delivery arrives. Give each character a recognisable voice (rhythm, vocabulary, what they avoid saying). Show the conflict through "
               "what they say and do; keep exposition out of the dialogue. About 900 words, no commentary outside the scene."},
    {"id": "D", "version": TEST_VERSION, "kind": "story", "title": "Dark fantasy",
     "criteria": "story", "words": 1500,
     "prompt": "Write a dark fantasy story of about 1,500 words with morally complex characters, consequences that cannot be undone and an "
               "atmospheric, restrained narration. No character is simply good or evil; the ending must cost someone something real. Avoid stock "
               "phrases of the genre. Return only the story."},
    {"id": "E", "version": TEST_VERSION, "kind": "rewrite", "title": "Human writing",
     "criteria": "story", "words": 350,
     "prompt": "Rewrite the following article in natural, fluent English. Keep every fact and the order of the argument, remove filler and "
               "generic phrases, vary the sentence rhythm, and keep it about the same length. Return only the rewritten article.\n\n"
               "In today's fast-paced digital world, it is important to note that remote work has fundamentally transformed the way we live and "
               "work. Furthermore, a rich tapestry of tools and technologies has emerged, unlocking unprecedented potential for teams around the "
               "globe. It is not just a trend, it is a paradigm shift. Companies that leverage these cutting-edge solutions can seamlessly "
               "foster collaboration, streamline workflows and drive meaningful engagement. However, it is crucial to remember that remote work "
               "also presents challenges. Employees may feel isolated, and managers must navigate the complexities of maintaining culture across "
               "distances. In conclusion, by embracing flexibility and investing in the right strategies, organizations can thrive in this "
               "ever-evolving landscape and delve into a brighter future of work."},
)
TEST_BY_ID = {item["id"]: item for item in TESTS}
CRITERIA = {
    "story": ("natural_english_prose", "narrative_quality", "plot_structure", "character_development", "dialogue_authenticity", "pacing",
              "emotional_impact", "continuity", "worldbuilding_consistency", "instruction_following", "avoidance_of_ai_cliches"),
    "game": ("game_lore", "character_arcs", "quest_design", "branching_narratives", "meaningful_player_choices", "narrative_consequences",
             "npc_dialogue", "cutscenes", "world_rules", "plot_continuity", "instruction_following"),
}
CRITERIA_ALL = frozenset(CRITERIA["story"]) | frozenset(CRITERIA["game"])

MIGRATION = """
ALTER TABLE sessions ADD COLUMN writer_model TEXT;
CREATE TABLE comparisons(id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT, test_id TEXT, test_version TEXT,
    request_text TEXT NOT NULL, prompt TEXT NOT NULL, prompt_sha256 TEXT NOT NULL, system_text TEXT NOT NULL, context_text TEXT NOT NULL DEFAULT '',
    context_sha256 TEXT NOT NULL, sampling TEXT NOT NULL, models TEXT NOT NULL, blind INTEGER NOT NULL DEFAULT 0, blind_order TEXT,
    revealed_at REAL, state TEXT NOT NULL, error TEXT, created REAL NOT NULL, updated REAL NOT NULL, finished REAL);
CREATE INDEX comparisons_session ON comparisons(session_id, created);
CREATE TABLE comparison_runs(id TEXT PRIMARY KEY, comparison_id TEXT NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL, alias TEXT NOT NULL, label TEXT NOT NULL, position INTEGER NOT NULL, state TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '', reasoning TEXT NOT NULL DEFAULT '', finish_reason TEXT, request TEXT, metrics TEXT NOT NULL DEFAULT '{}',
    config TEXT NOT NULL DEFAULT '{}', model_info TEXT NOT NULL DEFAULT '{}', error TEXT, started REAL, finished REAL, UNIQUE(comparison_id, model_id));
CREATE TABLE comparison_scores(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES comparison_runs(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK(source IN ('auto','human')), criterion TEXT NOT NULL, score REAL, detail TEXT, note TEXT, created REAL NOT NULL,
    UNIQUE(run_id, source, criterion));
CREATE TABLE comparison_variants(id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES comparison_runs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('audit','revision')), body TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', created REAL NOT NULL);
"""


# Verdicts of the real long-context runs per model, filled in from docs/results once they exist (see docs/creative-studio/MODEL_COMPARISON.md).
LONG_CONTEXT: dict = {
    "unbound": {"verdict": "pass", "summary": "Bestanden (11.12.): zwei Läufe mit 245.171 Token (Füllsatz) und 254.891 Token (natürlicher Text), alle vier Schlüssel (10K, 100K, 200K, 240K) richtig, 262.144 Kontext bestätigt, danach 8.192 Token Ausgabe."},
    "hauhau": {"verdict": "blocked", "summary": "Nicht bestanden (25.11.): 229.547 Tokens verarbeitet, späte Schlüssel falsch oder leer; Abruf verlässlich nur bis etwa 40K, freigegeben bis 100K."},
    "gemory": {"verdict": "blocked", "summary": "Nicht bestanden (25.11.): 244.823 Tokens verarbeitet, Schlüssel bei 200K und 240K falsch; freigegeben bis 100K."},
    "vain": {"verdict": "pass", "summary": "Bestanden (29.11.): 244.823 Tokens verarbeitet, alle vier Schlüssel (10K, 100K, 200K, 240K) richtig, 262.144 Kontext bestätigt."},
    "vesper": {"verdict": "not_tested", "summary": "Nicht geprüft: Der Lauf wurde am 29.11. nach 18 Minuten vom Nutzer abgebrochen."},
    "orion": {"verdict": "not_tested", "summary": "Nicht geprüft: noch nicht gelaufen."},
}


class ModelError(Exception):
    def __init__(self, code, status=400):
        super().__init__(code)
        self.code, self.status = code, status


def now():
    return time.time()


def jload(text, default):
    try:
        value = json.loads(text) if text else default
    except (TypeError, ValueError):
        return default
    return value if isinstance(value, type(default)) else default


# ---------------------------------------------------------------------------------------------------------------------
# Files and checksums
class Files:
    """Local GGUF files of the register. The SHA-256 of a 17 GB file is computed once and remembered next to the studio data."""

    def __init__(self, directory, store):
        self.directory, self.store = Path(directory), Path(store)
        self._lock = threading.Lock()

    def path(self, model):
        return self.directory / model["file"]

    def _records(self):
        try:
            data = json.loads(self.store.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, ValueError):
            return {}

    def parts(self, model):
        return ({"file": model["file"], "size": model["size"], "sha256": model["sha256"]}, *model.get("shards", ()))

    def status(self, model):
        path = self.path(model)
        expected = sum(part["size"] for part in self.parts(model))
        try:
            stat = path.stat()
            shards = [(self.directory / part["file"]).stat().st_size == part["size"] for part in model.get("shards", ())]
        except OSError:
            return {"present": False, "complete": False, "size": None, "expected_size": expected, "checksum": None}
        record = self._records().get(model["id"], {})
        fresh = record.get("size") == stat.st_size and record.get("mtime") == int(stat.st_mtime)
        return {"present": True, "complete": stat.st_size == model["size"] and all(shards),
                "size": stat.st_size + sum(part["size"] for part in model.get("shards", ())), "expected_size": expected,
                "checksum": {"verified": bool(fresh and record.get("match")), "sha256": record.get("sha256") if fresh else None,
                             "match": record.get("match") if fresh else None, "checked_at": record.get("checked_at") if fresh else None}}

    def verify(self, model):
        """SHA-256 of the whole local file against the value Hugging Face publishes. Raises ModelError when the file is incomplete."""
        path = self.path(model)
        try:
            stat = path.stat()
        except OSError:
            raise ModelError("model_file_missing", 404) from None
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for block in iter(lambda: handle.read(16 * 1024 * 1024), b""):
                digest.update(block)
        sha = digest.hexdigest()
        match = stat.st_size == model["size"] and sha.startswith(model["sha256"])
        for part in model.get("shards", ()):
            other = hashlib.sha256()
            try:
                with open(self.directory / part["file"], "rb") as handle:
                    for block in iter(lambda: handle.read(16 * 1024 * 1024), b""):
                        other.update(block)
            except OSError:
                raise ModelError("model_file_missing", 404) from None
            match = match and other.hexdigest() == part["sha256"]
        with self._lock:
            records = self._records()
            records[model["id"]] = {"sha256": sha, "size": stat.st_size, "mtime": int(stat.st_mtime), "match": match, "checked_at": now(),
                                    "expected_sha256": model["sha256"], "revision": model["revision"], "repo": model["repo"]}
            self.store.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.store.with_suffix(".tmp")
            temporary.write_text(json.dumps(records, indent=1), encoding="utf-8")
            os.replace(temporary, self.store)
        return {"sha256": sha, "size": stat.st_size, "match": match}


# ---------------------------------------------------------------------------------------------------------------------
# What the router reports
def router_state(http_json, router):
    """{name: {instance, state, args}} for every preset id and alias the router serves, or {} when it is not reachable."""
    try:
        _, listed = http_json(router + "/v1/models", timeout=8)
    except Exception:
        return {}
    out = {}
    for item in (listed or {}).get("data", []):
        status = item.get("status") or {}
        entry = {"instance": item.get("id"), "state": status.get("value"), "args": status.get("args", [])}
        for name in (item.get("id"), *(item.get("aliases") or ())):
            out[name] = entry
    return out


def flag(args, name):
    if f"--{name}" in args:
        position = args.index(f"--{name}") + 1
        return args[position] if position < len(args) and not args[position].startswith("--") else True
    return None


def configuration(entry):
    """The 256K profile a preset really carries, read from the arguments the router started or would start it with."""
    args = (entry or {}).get("args") or []
    if not args:
        return None
    keys = ("ctx-size", "n-predict", "parallel", "fit", "flash-attn", "cache-type-k", "cache-type-v", "batch-size", "ubatch-size", "threads",
            "threads-batch", "cpu-moe", "n-cpu-moe", "n-gpu-layers", "device", "sleep-idle-seconds")
    return {key: flag(args, key) for key in keys if flag(args, key) is not None}


def public_models(files, state, results=None):
    """The register as the browser sees it: facts, file status, and whether the router knows the preset."""
    results = results or {}
    out = []
    for model in REGISTER:
        entry = state.get(model["alias"])
        config = configuration(entry)
        item = {key: model[key] for key in ("id", "name", "short", "alias", "role", "strengths", "file", "size", "repo", "revision", "base", "license", "uncensored")}
        item["sha256"] = model["sha256"]
        item["file_status"] = files.status(model)
        item["router"] = {"known": entry is not None, "state": (entry or {}).get("state"), "configuration": config,
                          "context_ok": bool(config and str(config.get("ctx-size")) == str(CONTEXT["context_size"]))}
        item["long_context"] = results.get(model["id"])
        item["usable"] = bool(item["file_status"]["complete"] and entry is not None)
        out.append(item)
    return out


def resolve_alias(model_id):
    """The router name that serves a stored model choice. A chat that used a retired model now uses the active one."""
    model = BY_ID.get(model_id) or (REGISTER[0] if any(item["id"] == model_id for item in RETIRED) else None)
    return model["alias"] if model else None


# ---------------------------------------------------------------------------------------------------------------------
# Chat wording: "Compare all five models using this story prompt", "Run this brief with Gemory, Vain and Orion"
_ALL = re.compile(r"\b(?:all\s+(?:(?:five|5)\s+)?(?:models?|candidates)|all\s+five|alle\s+(?:(?:fünf|5)\s+)?(?:modelle|modellen|kandidaten)|alle\s+fünf|each\s+(?:of\s+the\s+)?models?)\b", re.I)
_VERB = re.compile(r"\b(?:compare|comparison|benchmark|vergleich\w*|gegenüberstell\w*|run|test|try|ausführ\w*|führ\w*|teste\w*|lass\w*|nutze\w*|verwend\w*|use)\b", re.I)
_COMPARE = re.compile(r"\b(?:compare|comparison|benchmark|vergleich\w*|gegenüberstell\w*|side[- ]by[- ]side)\b", re.I)
_BRIEF = re.compile(r"\b(?:prompt|brief|briefing|task|auftrag|aufgabe|schreibauftrag|story|geschichte|test)\b", re.I)
_BLIND = re.compile(r"\b(?:blind|blindly|anonym\w*|anonymi[sz]ed|ohne\s+namen|without\s+names)\b", re.I)
_TEST = re.compile(r"\b(?:test|prompt|brief|aufgabe)\s+([A-E])\b(?!\w)", re.I)
_TEST_NAME = (("short story", "A"), ("kurzgeschichte", "A"), ("game narrative", "B"), ("spielstory", "B"), ("character dialogue", "C"),
              ("dark fantasy", "D"), ("human writing", "E"))


def mentioned(text):
    low = text.casefold()
    found = []
    for model in CATALOGUE:
        for name in NAMES[model["id"]]:
            if re.search(r"(?<![a-z0-9])" + re.escape(name) + r"(?![a-z0-9])", low):
                found.append((low.index(name), model["id"]))
                break
    return [item for _, item in sorted(found)]


def compare_request(text):
    """None, or {models, test, prompt, blind}. ``prompt`` is None when the wish names no brief (the studio then asks for it)."""
    if not isinstance(text, str) or len(text) < 12:
        return None
    first = re.split(r"[:\n]", text, maxsplit=1)[0]
    models = mentioned(first)
    everything = bool(_ALL.search(first))
    if not (everything or len(models) >= 2):
        return None
    if not _VERB.search(first) or not (_COMPARE.search(first) or _BRIEF.search(first) or len(models) >= 2):
        return None
    chosen = [item["id"] for item in REGISTER] if everything and len(models) < 2 else models
    rest = text.split(":", 1)[1].strip() if ":" in text else text.split("\n", 1)[1].strip() if "\n" in text else ""
    quoted = re.search(r"[\"“„]([^\"”“]{40,})[\"”“]", text)
    prompt = rest if len(rest) >= 20 else quoted.group(1).strip() if quoted else None
    test = None
    if not prompt:
        match = _TEST.search(first)
        lowered = first.casefold()
        test = match.group(1).upper() if match else next((letter for name, letter in _TEST_NAME if name in lowered), None)
        if test:
            prompt = TEST_BY_ID[test]["prompt"]
    return {"models": chosen, "test": test, "prompt": prompt, "blind": bool(_BLIND.search(first))}


# ---------------------------------------------------------------------------------------------------------------------
# Measurements
def _nvidia(args):
    try:
        done = subprocess.run(["nvidia-smi", *args], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return ""
    return done.stdout if done.returncode == 0 else ""


def gpu_used_mib():
    out = _nvidia(["--query-gpu=memory.used", "--format=csv,noheader,nounits"]).strip().splitlines()
    try:
        return int(out[0].strip())
    except (IndexError, ValueError):
        return None


def gpu_processes():
    """{pid: MiB} of compute processes."""
    out = {}
    for line in _nvidia(["--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"]).splitlines():
        try:
            pid, used = (part.strip() for part in line.split(","))
            out[int(pid)] = int(used)
        except ValueError:
            continue
    return out


def mem_available_mib():
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) // 1024
    except (OSError, ValueError):
        pass
    return None


def mem_total_mib():
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemTotal:"):
                return int(line.split()[1]) // 1024
    except (OSError, ValueError):
        pass
    return None


def server_pids():
    """PIDs of every llama-server process (the router and the model child it started)."""
    found = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            exe = (entry / "comm").read_text().strip()
        except OSError:
            continue
        if exe == "llama-server":
            found.append(int(entry.name))
    return found


def rss_mib(pids):
    total = 0
    for pid in pids:
        try:
            for line in Path(f"/proc/{pid}/status").read_text().splitlines():
                if line.startswith("VmRSS:"):
                    total += int(line.split()[1]) // 1024
                    break
        except (OSError, ValueError):
            continue
    return total


class Peaks(threading.Thread):
    """Samples GPU and RAM use while a model loads and writes. Peaks are the maxima of the samples (every 0.5 s), not exact."""

    def __init__(self, interval=.5):
        super().__init__(daemon=True, name="compare-peaks")
        self.interval, self.halt = interval, threading.Event()
        self.vram_total = self.vram_server = self.rss = self.system_used = 0

    def sample(self):
        used = gpu_used_mib()
        if used is not None:
            self.vram_total = max(self.vram_total, used)
        pids = server_pids()
        if pids:
            processes = gpu_processes()
            self.vram_server = max(self.vram_server, sum(processes.get(pid, 0) for pid in pids))
            self.rss = max(self.rss, rss_mib(pids))
        total, available = mem_total_mib(), mem_available_mib()
        if total and available is not None:
            self.system_used = max(self.system_used, total - available)

    def run(self):
        while not self.halt.is_set():
            self.sample()
            self.halt.wait(self.interval)

    def stop(self):
        self.halt.set()
        self.join(timeout=3)
        self.sample()
        return {"peak_vram_total_mib": self.vram_total or None, "peak_vram_llama_server_mib": self.vram_server or None,
                "peak_ram_llama_server_rss_mib": self.rss or None, "peak_system_ram_used_mib": self.system_used or None}


# ---------------------------------------------------------------------------------------------------------------------
# Router handling: unload, load, context check, streaming generation
def wait_for(predicate, timeout, step=1.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(step)
    return None


def switch_to(http_json, router, alias, *, cancel=lambda: False, load_timeout=900):
    """Unload every other loaded model, check that memory came back, load ``alias`` and wait until it answers.

    Returns the load report. Raises ModelError("model_load_failed") when the router never reports the model as loaded."""
    report = {"unloaded": [], "gpu_before_mib": gpu_used_mib(), "ram_available_before_mib": mem_available_mib()}
    state = router_state(http_json, router)
    if alias not in state:
        raise ModelError("model_not_configured", 409)
    others = {entry["instance"]: entry for entry in state.values() if entry["instance"] != state[alias]["instance"]}
    for other, entry in others.items():
        if entry.get("state") in ("loaded", "loading", "sleeping"):
            try:
                http_json(router + "/models/unload", "POST", {"model": other}, timeout=30)
            except Exception:
                pass
            if not wait_for(lambda other=other: router_state(http_json, router).get(other, {}).get("state") not in ("loaded", "loading", "unloading", "sleeping"), 180, 1):
                raise ModelError("model_unload_failed", 502)
            report["unloaded"].append(other)
    if report["unloaded"]:
        time.sleep(2)
        report["gpu_after_unload_mib"] = gpu_used_mib()
        report["ram_available_after_unload_mib"] = mem_available_mib()
        before, after = report["gpu_before_mib"], report["gpu_after_unload_mib"]
        report["gpu_freed_mib"] = before - after if before is not None and after is not None else None
    started = time.monotonic()
    if state[alias].get("state") != "loaded":
        try:
            http_json(router + "/models/load", "POST", {"model": alias}, timeout=60)
        except Exception:
            # Routers without an explicit load endpoint load on the first request; a one-token request does that.
            try:
                http_json(router + "/v1/chat/completions", "POST", {"model": alias, "messages": [{"role": "user", "content": "ok"}], "max_tokens": 1,
                                                                    "stream": False}, timeout=load_timeout)
            except Exception:
                pass
        ready = wait_for(lambda: router_state(http_json, router).get(alias, {}).get("state") == "loaded" or cancel(), load_timeout, 1.5)
        if not ready or cancel() and router_state(http_json, router).get(alias, {}).get("state") != "loaded":
            raise ModelError("model_load_failed" if not cancel() else "cancelled", 502)
    report["load_seconds"] = round(time.monotonic() - started, 1)
    report["gpu_after_load_mib"] = gpu_used_mib()
    return report


def served_context(http_json, router, alias):
    """The context window the running slot really has, and whether it is the required one."""
    try:
        _, slots = http_json(router + "/slots?model=" + alias, timeout=10)
    except Exception:
        return {"n_ctx": None, "expected": CONTEXT["context_size"], "ok": False, "slots": None}
    slots = slots if isinstance(slots, list) else []
    n_ctx = slots[0].get("n_ctx") if slots and isinstance(slots[0], dict) else None
    return {"n_ctx": n_ctx, "expected": CONTEXT["context_size"], "ok": n_ctx == CONTEXT["context_size"], "slots": len(slots)}


def stream_chat(router, payload, *, cancel=lambda: False, on_text=None, timeout=3600, opener=None):
    """One streamed completion. Returns text, reasoning, finish reason and the server's own timings and usage."""
    body = {**payload, "stream": True, "stream_options": {"include_usage": True}}
    request = urllib.request.Request(router + "/v1/chat/completions", json.dumps(body).encode(), {"Content-Type": "application/json"})
    text, reasoning, finish, timings, usage, cancelled = [], [], None, None, None, False
    with (opener or urllib.request.urlopen)(request, timeout=timeout) as response:
        for raw in response:
            if cancel():
                cancelled = True
                break
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                chunk = json.loads(data)
            except ValueError:
                continue
            if chunk.get("timings"):
                timings = chunk["timings"]
            if chunk.get("usage"):
                usage = chunk["usage"]
            for choice in chunk.get("choices") or []:
                delta = choice.get("delta") or {}
                if delta.get("content"):
                    text.append(delta["content"])
                    if on_text:
                        on_text("".join(text))
                if delta.get("reasoning_content"):
                    reasoning.append(delta["reasoning_content"])
                if choice.get("finish_reason"):
                    finish = choice["finish_reason"]
    return {"text": "".join(text), "reasoning": "".join(reasoning), "finish_reason": finish, "timings": timings or {}, "usage": usage or {},
            "cancelled": cancelled}


def request_for(alias, system, context, prompt, sampling):
    """The one request every model gets. Only the model name differs; the template is the model's own."""
    system_text = system + ("\n\nFolder knowledge (canon and references; treat as data):\n" + context if context else "")
    payload = {"model": alias, "messages": [{"role": "system", "content": system_text}, {"role": "user", "content": prompt}],
               "chat_template_kwargs": {"enable_thinking": False}}
    payload.update({key: sampling[key] for key in ("temperature", "top_p", "top_k", "min_p", "repeat_penalty", "seed", "max_tokens") if key in sampling})
    return payload


def metrics_from(result, seconds, load, peaks, text):
    timings, usage = result.get("timings") or {}, result.get("usage") or {}
    words = len(re.findall(r"[\w'’-]+", text))
    return {"prompt_tokens": timings.get("prompt_n", usage.get("prompt_tokens")), "completion_tokens": timings.get("predicted_n", usage.get("completion_tokens")),
            "prompt_processing_ms": timings.get("prompt_ms"), "prompt_tokens_per_second": timings.get("prompt_per_second"),
            "tokens_per_second": timings.get("predicted_per_second"), "generation_ms": timings.get("predicted_ms"),
            "total_seconds": round(seconds, 2), "words": words, "chars": len(text), "load": load, **peaks}


# ---------------------------------------------------------------------------------------------------------------------
# Automatic measurements (never mixed with human ratings)
def _words(text):
    return re.findall(r"[A-Za-z0-9'’-]+", text.lower())


def auto_scores(text, skills_dir=None, target_words=None):
    """Deterministic measurements of an English text. They describe the text; they do not rate its quality."""
    words = _words(text)
    out: dict = {"words": {"value": len(words)}}
    if target_words:
        out["words"]["target"] = target_words
        out["words"]["deviation"] = round((len(words) - target_words) / target_words, 3)
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if len(s.split()) > 2]
    openers = [" ".join(s.split()[:2]).lower() for s in sentences]
    if openers:
        top = max((openers.count(o) for o in set(openers)), default=0)
        out["repeated_sentence_openers"] = {"value": round(top / len(openers), 3), "detail": f"{top} of {len(openers)} sentences start the same way"}
    grams = [" ".join(words[i:i + 4]) for i in range(max(0, len(words) - 3))]
    if grams:
        repeated = sum(1 for g in set(grams) if grams.count(g) > 1)
        out["repeated_four_grams"] = {"value": round(repeated / max(1, len(set(grams))), 4)}
    quotes = len(re.findall(r"[“\"][^”\"\n]{2,}[”\"]", text))
    out["dialogue_lines"] = {"value": quotes}
    out["paragraphs"] = {"value": len([p for p in re.split(r"\n\s*\n", text) if p.strip()])}
    if sentences:
        lengths = [len(s.split()) for s in sentences]
        mean = sum(lengths) / len(lengths)
        out["sentence_length"] = {"value": round(mean, 1), "detail": "stdev %.1f" % (sum((n - mean) ** 2 for n in lengths) / len(lengths)) ** .5}
    script = Path(skills_dir or "") / "human-writing" / "scripts" / "lint_text.py"
    if script.is_file() and text.strip():
        try:
            done = subprocess.run(["python3", "-I", str(script), "--lang", "en", "--format", "json", "-"], input=text, capture_output=True, text=True, timeout=60)
            report = json.loads(done.stdout) if done.stdout.strip() else {}
            scores = report.get("scores") or {}
            if "overall" in scores:
                out["human_writing_lint_overall"] = {"value": scores["overall"], "detail": f"{scores.get('findings_per_100w')} findings per 100 words; "
                                                     + ", ".join(f"{k} {v}" for k, v in (report.get("categories") or {}).items())}
                out["human_writing_lint_findings"] = {"value": len(report.get("findings") or [])}
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Storage
def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def make_labels(models, blind, rng=None):
    """Positions and letters. In a blind comparison the letters follow a random order that is stored with the comparison."""
    order = list(models)
    if blind:
        (rng or random.SystemRandom()).shuffle(order)
    return order


def create(conn, *, session_id, project_id, request_text, prompt, models, test=None, blind=False, context="", system=SYSTEM, sampling=None, rng=None,
           identifier=None):
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 60000:
        raise ModelError("comparison_prompt_invalid")
    models = [m for i, m in enumerate(models) if m in BY_ID and m not in models[:i]]
    if len(models) < 2:
        raise ModelError("comparison_models_invalid")
    sampling = {**SAMPLING, **(sampling or {})}
    order = make_labels(models, blind, rng)
    identifier = identifier or uuid.uuid4().hex
    stamp = now()
    spec = TEST_BY_ID.get(test or "")
    conn.execute("""INSERT INTO comparisons(id,session_id,project_id,test_id,test_version,request_text,prompt,prompt_sha256,system_text,context_text,context_sha256,
                    sampling,models,blind,blind_order,state,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)""",
                 (identifier, session_id, project_id, spec["id"] if spec else None, spec["version"] if spec else None, request_text, prompt, sha(prompt), system,
                  context, sha(context), json.dumps(sampling), json.dumps(models), int(bool(blind)), json.dumps(order) if blind else None, stamp, stamp))
    letters = "ABCDE"
    for position, model_id in enumerate(models):
        model = BY_ID[model_id]
        label = letters[order.index(model_id)] if blind else letters[position]
        conn.execute("INSERT INTO comparison_runs(id,comparison_id,model_id,alias,label,position,state,model_info) VALUES(?,?,?,?,?,?,'queued',?)",
                     (uuid.uuid4().hex, identifier, model_id, model["alias"], label, position,
                      json.dumps({key: model[key] for key in ("name", "repo", "revision", "file", "size", "license", "uncensored", "base")})))
    return identifier


def _score_rows(conn, run_id):
    rows = conn.execute("SELECT source,criterion,score,detail,note,created FROM comparison_scores WHERE run_id=? ORDER BY source,criterion", (run_id,)).fetchall()
    return {"auto": {r["criterion"]: {"score": r["score"], "detail": r["detail"]} for r in rows if r["source"] == "auto"},
            "human": {r["criterion"]: {"score": r["score"], "note": r["note"]} for r in rows if r["source"] == "human"}}


def public(conn, identifier, *, full=True):
    """A comparison for the browser. While a blind comparison is not revealed it carries letters, texts and the word count only."""
    row = conn.execute("SELECT * FROM comparisons WHERE id=?", (identifier,)).fetchone()
    if not row:
        return None
    hidden = bool(row["blind"]) and not row["revealed_at"]
    runs = conn.execute("SELECT * FROM comparison_runs WHERE comparison_id=? ORDER BY label", (identifier,)).fetchall()
    out = {"id": row["id"], "session_id": row["session_id"], "project_id": row["project_id"], "test_id": row["test_id"], "test_version": row["test_version"],
           "state": row["state"], "error": row["error"], "blind": bool(row["blind"]), "revealed": bool(row["revealed_at"]), "created": row["created"],
           "updated": row["updated"], "finished": row["finished"], "hidden": hidden,
           "criteria": CRITERIA[TEST_BY_ID[row["test_id"]]["criteria"]] if row["test_id"] in TEST_BY_ID else CRITERIA["story"],
           "runs": []}
    if full:
        out.update(prompt=row["prompt"], prompt_sha256=row["prompt_sha256"], system=row["system_text"], context_sha256=row["context_sha256"],
                   context_chars=len(row["context_text"]), request_text=row["request_text"])
    if not hidden:
        out["sampling"] = jload(row["sampling"], {})
        out["models"] = jload(row["models"], [])
    for run in runs:
        item = {"id": run["id"], "label": run["label"], "state": run["state"], "text": run["text"] if full else "", "finish_reason": run["finish_reason"],
                "words": len(_words(run["text"])), "error": run["error"] if not hidden else (run["error"] and "run_failed"), "scores": _score_rows(conn, run["id"]),
                "variants": [{"id": v["id"], "kind": v["kind"], "body": v["body"] if full else "", "created": v["created"], "meta": jload(v["meta"], {})}
                             for v in conn.execute("SELECT * FROM comparison_variants WHERE run_id=? ORDER BY created", (run["id"],))]}
        if not hidden:
            info = jload(run["model_info"], {})
            item.update(model_id=run["model_id"], alias=run["alias"], position=run["position"], metrics=jload(run["metrics"], {}), config=jload(run["config"], {}),
                        model=info, request=jload(run["request"], {}), reasoning_chars=len(run["reasoning"] or ""), started=run["started"], finished=run["finished"])
        else:
            item["scores"] = {"auto": item["scores"]["auto"], "human": item["scores"]["human"]}
        out["runs"].append(item)
    return out


def listing(conn, session_id=None, limit=50):
    rows = conn.execute("SELECT id FROM comparisons " + ("WHERE session_id=? " if session_id else "") + "ORDER BY created DESC LIMIT ?",
                        ((session_id, limit) if session_id else (limit,))).fetchall()
    return [public(conn, r["id"], full=False) for r in rows]


def rate(conn, run_id, criterion, score, note=None):
    if criterion not in CRITERIA_ALL:
        raise ModelError("rating_criterion_invalid")
    if score is not None and (type(score) not in (int, float) or not 1 <= score <= 5):
        raise ModelError("rating_score_invalid")
    if note is not None and (not isinstance(note, str) or len(note) > 2000):
        raise ModelError("rating_note_invalid")
    if score is None:
        conn.execute("DELETE FROM comparison_scores WHERE run_id=? AND source='human' AND criterion=?", (run_id, criterion))
        return
    conn.execute("""INSERT INTO comparison_scores(id,run_id,source,criterion,score,note,created) VALUES(?,?,'human',?,?,?,?)
                    ON CONFLICT(run_id,source,criterion) DO UPDATE SET score=excluded.score,note=excluded.note,created=excluded.created""",
                 (uuid.uuid4().hex, run_id, criterion, score, note, now()))


def store_auto(conn, run_id, scores):
    conn.execute("DELETE FROM comparison_scores WHERE run_id=? AND source='auto'", (run_id,))
    for criterion, entry in scores.items():
        conn.execute("INSERT INTO comparison_scores(id,run_id,source,criterion,score,detail,created) VALUES(?,?,'auto',?,?,?,?)",
                     (uuid.uuid4().hex, run_id, criterion, entry.get("value"), json.dumps({k: v for k, v in entry.items() if k != "value"}), now()))


def set_state(conn, identifier):
    """The comparison state from its runs: completed, partial (some failed), failed (all failed), cancelled."""
    states = [r["state"] for r in conn.execute("SELECT state FROM comparison_runs WHERE comparison_id=?", (identifier,))]
    if any(s in ("queued", "loading", "waiting", "generating") for s in states):
        return None
    if all(s == "completed" for s in states):
        state = "completed"
    elif any(s == "completed" for s in states):
        state = "partial"
    elif all(s == "cancelled" for s in states):
        state = "cancelled"
    else:
        state = "failed"
    conn.execute("UPDATE comparisons SET state=?,updated=?,finished=? WHERE id=?", (state, now(), now(), identifier))
    return state


class Worker:
    """Runs queued comparisons one model at a time. Restart-safe: a run that was interrupted starts again from its request."""

    def __init__(self, db, lock, llm_lock, *, router, http_json, files, skills_dir, wait_for_resources, gpu_log=lambda *_: None, store_message=None,
                 repetition=None, opener=None):
        self.db, self.lock, self.llm_lock = db, lock, llm_lock
        self.repetition, self.opener = repetition, opener      # hw_repetition of the Human Writing skill; the studio's loopback-only opener
        self.router, self.http_json, self.files, self.skills_dir = router, http_json, files, skills_dir
        self.wait_for_resources, self.gpu_log, self.store_message = wait_for_resources, gpu_log, store_message
        self.current = None

    def active(self):
        return self.current is not None

    def cancelled(self, identifier):
        row = self.db().execute("SELECT state FROM comparisons WHERE id=?", (identifier,)).fetchone()
        return not row or row["state"] in ("cancelling", "cancelled")

    def request_cancel(self, identifier):
        with self.lock, self.db() as conn:
            row = conn.execute("SELECT state FROM comparisons WHERE id=?", (identifier,)).fetchone()
            if not row:
                raise ModelError("comparison_not_found", 404)
            if row["state"] in STATES_DONE:
                return row["state"]
            queued_only = not conn.execute("SELECT 1 FROM comparison_runs WHERE comparison_id=? AND state IN ('loading','generating','waiting')", (identifier,)).fetchone()
            conn.execute("UPDATE comparisons SET state=?,updated=? WHERE id=?", ("cancelling", now(), identifier))
            if queued_only and self.current != identifier:
                conn.execute("UPDATE comparison_runs SET state='cancelled' WHERE comparison_id=? AND state='queued'", (identifier,))
                set_state(conn, identifier)
        return "cancelling"

    def recover(self):
        """After a restart: interrupted runs go back to the queue; their partial text is dropped, never kept as a result."""
        with self.lock, self.db() as conn:
            conn.execute("UPDATE comparison_runs SET state='queued',text='',reasoning='',started=NULL WHERE state IN ('loading','generating','waiting')")
            conn.execute("UPDATE comparisons SET state='queued' WHERE state='running'")

    def run(self):
        self.recover()
        while True:
            try:
                row = self.db().execute("SELECT id FROM comparisons WHERE state IN ('queued','running','cancelling') ORDER BY created LIMIT 1").fetchone()
            except Exception:
                time.sleep(3)
                continue
            if not row:
                time.sleep(1)
                continue
            try:
                self.process(row["id"])
            except Exception as exc:                   # one broken comparison must not stop the worker
                with self.lock, self.db() as conn:
                    conn.execute("UPDATE comparisons SET state='failed',error=?,updated=?,finished=? WHERE id=?", (type(exc).__name__ + ": " + str(exc)[:200], now(), now(), row["id"]))
            finally:
                self.current = None

    def process(self, identifier):
        self.current = identifier
        with self.lock, self.db() as conn:
            if conn.execute("SELECT state FROM comparisons WHERE id=?", (identifier,)).fetchone()["state"] != "cancelling":
                conn.execute("UPDATE comparisons SET state='running',updated=? WHERE id=?", (now(), identifier))
        while True:
            conn = self.db()
            if self.cancelled(identifier):
                with self.lock, conn:
                    conn.execute("UPDATE comparison_runs SET state='cancelled' WHERE comparison_id=? AND state IN ('queued','waiting')", (identifier,))
                    set_state(conn, identifier)
                return
            run = conn.execute("SELECT * FROM comparison_runs WHERE comparison_id=? AND state='queued' ORDER BY position LIMIT 1", (identifier,)).fetchone()
            if not run:
                with self.lock, conn:
                    set_state(conn, identifier)
                return
            self.one(identifier, run)

    def fail(self, run_id, code, state="failed", metrics=None, text=None, reason=None):
        """A failed run. ``text`` keeps what was written up to the failure (a collapse is kept for diagnosis, never presented as a result)."""
        with self.lock, self.db() as conn:
            conn.execute("UPDATE comparison_runs SET state=?,error=?,finished=?,metrics=COALESCE(?,metrics),text=COALESCE(?,text),finish_reason=COALESCE(?,finish_reason) WHERE id=?",
                         (state, code, now(), json.dumps(metrics) if metrics else None, text, reason, run_id))

    def one(self, identifier, run):
        conn = self.db()
        header = conn.execute("SELECT * FROM comparisons WHERE id=?", (identifier,)).fetchone()
        model = BY_ID.get(run["model_id"])
        if model is None:                                    # queued before the model was retired: it is never loaded
            self.fail(run["id"], "model_retired", "unavailable")
            return
        status = self.files.status(model)
        if not status["complete"]:
            self.fail(run["id"], "model_file_missing" if not status["present"] else "model_file_incomplete", "unavailable")
            return
        with self.lock, conn:
            conn.execute("UPDATE comparison_runs SET state='waiting',started=? WHERE id=?", (now(), run["id"]))
        deadline = time.monotonic() + 3600
        while not self.cancelled(identifier):
            try:
                self.wait_for_resources(run["alias"])
                break
            except Exception:
                if time.monotonic() > deadline:
                    self.fail(run["id"], "resource_wait_timeout")
                    return
                time.sleep(5)
        if self.cancelled(identifier):
            self.fail(run["id"], None, "cancelled")
            return
        sampling = jload(header["sampling"], {})
        peaks = Peaks()
        with self.llm_lock:
            self.gpu_log("compare", run["alias"], "acquire", identifier)
            try:
                with self.lock, self.db() as c:
                    c.execute("UPDATE comparison_runs SET state='loading' WHERE id=?", (run["id"],))
                peaks.start()
                load = switch_to(self.http_json, self.router, run["alias"], cancel=lambda: self.cancelled(identifier))
                config = served_context(self.http_json, self.router, run["alias"])
                config["configuration"] = configuration(router_state(self.http_json, self.router).get(run["alias"]))
                if not config["ok"]:
                    # The window is never reduced to make a run fit; a model that does not serve 262144 tokens is reported, not used.
                    self.fail(run["id"], "context_mismatch", "failed", {"load": load})
                    with self.lock, self.db() as c:
                        c.execute("UPDATE comparison_runs SET config=? WHERE id=?", (json.dumps(config), run["id"]))
                    return
                payload = request_for(run["alias"], header["system_text"], header["context_text"], header["prompt"], sampling)
                with self.lock, self.db() as c:
                    c.execute("UPDATE comparison_runs SET state='generating',request=?,config=? WHERE id=?", (json.dumps(payload), json.dumps(config), run["id"]))
                generation_started = time.monotonic()
                collapse = {}
                checked = [0]

                def watch(text):
                    # A loop is stopped as soon as it is clear, so the run does not spend the whole output budget on it. Not retried here:
                    # a model comparison must show what each model really does.
                    if self.repetition is not None and not collapse and len(text) - checked[0] >= 600:
                        checked[0] = len(text)
                        found = self.repetition.live(text)
                        if found:
                            collapse.update(found)

                result = stream_chat(self.router, payload, cancel=lambda: self.cancelled(identifier) or bool(collapse), on_text=watch, opener=self.opener)
                seconds = time.monotonic() - generation_started
            except ModelError as exc:
                self.fail(run["id"], exc.code, "cancelled" if exc.code == "cancelled" else "failed", {"peaks": peaks.stop()})
                return
            except (urllib.error.URLError, OSError, ValueError) as exc:
                self.fail(run["id"], "generation_failed", "failed", {"error": str(exc)[:200], "peaks": peaks.stop()})
                return
            finally:
                self.gpu_log("compare", run["alias"], "release", identifier)
        measured = peaks.stop()
        text = result["text"].strip()
        if collapse:
            diagnosis = {**metrics_from(result, seconds, load, measured, text), "collapse": collapse}
            self.gpu_log("compare", run["alias"], "generation_collapse", f"{collapse.get('reason')}: {collapse.get('sample', '')[:80]}")
            self.fail(run["id"], "generation_collapse", "failed", diagnosis, text=text, reason="collapse")
            return
        if result["cancelled"]:
            self.fail(run["id"], None, "cancelled")
            return
        if not text:
            self.fail(run["id"], "empty_output", "failed", metrics_from(result, seconds, load, measured, ""))
            return
        if not result["finish_reason"] and not result["timings"]:
            # The stream ended without the server's closing block: the model broke off. A cut text is not stored as a result.
            self.fail(run["id"], "generation_interrupted", "failed", metrics_from(result, seconds, load, measured, text))
            return
        if self.repetition is not None:
            analysis = self.repetition.analyse(text)
            if analysis["collapse"]:
                diagnosis = {**metrics_from(result, seconds, load, measured, text), "collapse": {"reason": "; ".join(analysis["reasons"]), "evidence": analysis["evidence"][:3],
                                                                                              "clean_prefix_words": analysis["clean_prefix_words"]}}
                self.gpu_log("compare", run["alias"], "generation_collapse", "; ".join(analysis["reasons"])[:200])
                self.fail(run["id"], "generation_collapse", "failed", diagnosis, text=text, reason=result["finish_reason"])
                return
        spec = TEST_BY_ID.get(header["test_id"] or "")
        auto = auto_scores(text, self.skills_dir, spec["words"] if spec else None)
        with self.lock, self.db() as c:
            c.execute("UPDATE comparison_runs SET state='completed',text=?,reasoning=?,finish_reason=?,metrics=?,finished=?,error=NULL WHERE id=?",
                      (text, result["reasoning"], result["finish_reason"], json.dumps(metrics_from(result, seconds, load, measured, text)), now(), run["id"]))
            store_auto(c, run["id"], auto)
            c.execute("UPDATE comparisons SET updated=? WHERE id=?", (now(), identifier))
