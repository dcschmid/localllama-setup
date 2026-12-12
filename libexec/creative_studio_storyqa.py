"""Story quality gates that sit on top of the production audits.

Everything here is deterministic and free of model calls: the racing result and championship logic, the
cross-chapter writing-pattern candidates, the validation of an exported manuscript package and the structured
quality report. The production worker owns the model calls and hands their (quote-verified) answers to these
functions. A check that did not run is reported as NOT CHECKED and never counts as a pass.
"""

import re
import struct
import zlib
from collections import defaultdict
from itertools import groupby

PASS, WARNING, FAIL, NOT_CHECKED = "PASS", "WARNING", "FAIL", "NOT CHECKED"
# Overall status: a failure outranks an unchecked area, which outranks a warning. Unchecked never reads as success.
RANK = {PASS: 0, WARNING: 1, NOT_CHECKED: 2, FAIL: 3}
CHECKS = (("chapters", "Kapitel vollständig"), ("continuity", "Narrative Continuity"),
          ("characters", "Character Consistency"), ("plot", "Plot Logic"), ("world", "World Rules"),
          ("ending", "Ending Quality"), ("human_writing", "Human-Writing-Audit"),
          ("illustrations", "Illustration Validation"), ("export", "Export Validation"))
LABELS = dict(CHECKS)
ASPECTS = ("continuity", "character", "plot", "world")
ASPECT_CHECK = {"continuity": "continuity", "character": "characters", "plot": "plot", "world": "world"}
ASPECT_CATEGORY = {"continuity": "continuity", "character": "character", "plot": "plot", "world": "continuity"}
TOKEN = re.compile(r"[^\W_]+(?:[’'-][^\W_]+)*", re.UNICODE)


def worst(statuses):
    return max(statuses, key=RANK.__getitem__, default=NOT_CHECKED)


# ---------------------------------------------------------------- prompts of the model gates

# A finding whose own reasoning concedes that nothing is contradicted must not stop a production as a blocker.
HEDGES = re.compile(
    r"not (?:strictly |directly |necessarily )?(?:a )?contradict|(?:unexplained|unclear|ambiguous) rather than|rather than (?:a )?(?:direct )?contradict|"
    r"no explicit (?:room|contradiction)|does not explicitly (?:deny|contradict|state)|not explicitly (?:contradict|denied|stated)|"
    r"could (?:also )?be (?:read|explained)|may (?:well )?have (?:happened|occurred) off.?page|"
    r"kein (?:direkter |echter )?widerspruch|nicht widerlegt|bleibt unerkl(?:ä|ae)rt|reads as an accidental (?:restatement|repetition)", re.I)


def hedged(*texts):
    """True when the reasoning of a finding concedes that there is no contradiction (a gap or a repetition, not a conflict)."""
    return any(HEDGES.search(text or "") for text in texts)


def prompt_continuity(racing):
    text = (
        "Continuity gate for ONE finished chapter. Compare the chapter with the approved plan, the story bible, the prior "
        "chapters' observations and the STORY STATE LEDGER. Check characters and their traits, places and routes, the order of "
        "time, the events of earlier chapters, injuries and technical damage, whether and how each was repaired and what the repair "
        "changes, relationships and conflicts, open plot threads, and world rules and established facts. "
        "Report only concrete contradictions: two statements that cannot both be true, inside the chapter or against earlier "
        "statements. A gap, something left unexplained or not shown, an unnamed person, or an unclear reading is NOT a "
        "contradiction. Repeated wording, repeated dialogue and other stylistic repetition are not continuity defects either "
        "(a separate pattern audit covers them). Copy the exact contradicting passage "
        "into quote and copy the earlier statement or fact verbatim into related_quote. A defect or injury that was established as "
        "unrepaired and then ignored, or a machine or person that is used again with no recovery or repair shown, is a "
        "contradiction (aspect plot). Things that are merely not mentioned are not contradictions. Do not report style. "
        "Aspect: continuity = time, place, route, order of events; character = traits, knowledge, relationships; "
        "plot = cause and effect, damage, repairs, open threads; world = rules and established facts. "
        "Then record up to 14 state entries later chapters must respect: injuries, damage, repairs (open or resolved), "
        "relationships and conflicts, open threads, world rules, who and how many take part in a race (kind field), places "
        "and routes. Each state entry carries an exact quote from this chapter. Use the story language.")
    if racing:
        text += (" This is a racing story. Also check the starting field and participants, lap counts and their order, "
                 "overtaking moves, positions and finishes, technical defects, pit stops, track hazards, race rules and safety "
                 "measures. Never assume that only the named main characters take part: count only the participants the text "
                 "states, and unnamed background entrants are allowed. A field stated as large and later shown as small is a "
                 "contradiction only if the text itself equates the two.")
    return text


def prompt_races():
    return (
        "Extract only what the chapter states about races. For every race run in this chapter give its label, and the "
        "classification the text actually states: driver, position as an integer (0 when the text gives no position), status "
        "(finished, dnf for a retirement or stop, dsq for a disqualification, unknown when unclear) and an exact quote. Never "
        "infer a position from who is mentioned, and never assume that only the named characters took part. In field list "
        "statements about who or how many take part, with an exact quote. In championship set promised to yes when the chapter "
        "announces a championship, series title or overall winner that is still to be decided, with the exact promise_quote. "
        "Scoring a championship point, a points lead or an ongoing season is not an announcement of a decision. "
        "Set champion to the person the text explicitly declares champion or overall winner of the championship (not the winner "
        "of a single race), with the exact decision_quote; otherwise leave them empty.")


def prompt_ending():
    return (
        "Story ending gate for the whole manuscript. Answer every checklist item with yes, partial or no, a specific note, and "
        "an exact quote from the manuscript that supports a partial or no answer. ITEMS: "
        + "; ".join(f"{name}: {label}" for name, label in ENDING_LABELS.items())
        + ". An open ending is allowed when the story intends it: set open_ending to intended and quote it in open_evidence, "
        "to unintended when the story just stops, or not_open for a closed story. Do not demand a happy ending and do not "
        "demand explanations the story does not need. Judge from the text and the plan, not from your own taste. Use the story language.")


def prompt_patterns():
    return (
        "Writing-pattern audit across ALL chapters of one manuscript. Find recurring patterns that read as accidental: "
        "metaphors or images used again and again, identical sentence constructions, repeated emotional descriptions, redundant "
        "flashbacks or recaps of what the reader already knows, over-explained character development, repeated scene "
        "information, and generic chapter endings. A repetition that works as a deliberate leitmotif or a plan motif is not a "
        "defect: set leitmotif to yes for it. Preserve the individual narrative voice and never ask for one uniform style. For "
        "each finding give the chapter, an exact quote, a related_quote of the earlier occurrence when one exists, why it is a "
        "pattern and a short suggestion. Keep every quote under 25 words and every explanation to one sentence; report at most "
        "the 8 clearest patterns. Do not rewrite anything. Return an empty list when the manuscript has no such pattern. "
        "Use the story language.")


# ---------------------------------------------------------------- racing and championship logic

# The scoring authority of the Riff Racers world: foundation/results.json "championship_points" and
# core/championship/rules.lua, documented in the game repository's docs/world-championships.md.
RIFF_RACERS = {
    "id": "riff-racers", "name": "Riff Racers",
    "points": (25, 20, 16, 13, 11, 9, 7, 5, 4, 3, 2, 1), "zero": ("dnf", "dsq"),
    "tie_break": ("points", "count of first to twelfth places", "last classified race position", "stable driver identity"),
    "source": "riff-racers docs/world-championships.md (foundation/results.json championship_points)",
}
RACING_TERMS = re.compile(r"\b(?:rac(?:e|es|ing|er|ers)|grand prix|lap|laps|kart|karts|pit lane|pit stop|"
                          r"rennen|rennstrecke|rundenzeit|runden|boxengasse|boxenstopp|pole position|zieleinlauf)\b", re.I)
PROMISE = re.compile(r"\b(?:championships?(?!\s+points?\b)|title decider|series (?:title|decider)|meisterschaft\w*|gesamtwertung|"
                     r"weltmeister\w*)\b", re.I)
POINTS_TABLE = re.compile(r"(?:points?|punkte(?:system)?|scoring|wertung)\s*(?:table|tabelle)?\s*[:=]\s*"
                          r"((?:\d{1,3}\s*[,;/]\s*){2,}\d{1,3})", re.I)
STATUS_WORDS = {"finished": "finished", "dnf": "dnf", "dsq": "dsq", "disqualified": "dsq", "unknown": "unknown"}


def racing_story(*texts):
    """A racing story mentions racing in several distinct ways. One incidental word does not qualify."""
    found = {m.group().casefold() for text in texts for m in RACING_TERMS.finditer(text or "")}
    return len(found) >= 3


def points_only(quote):
    """A sentence that only mentions championship points ("her first championship point") describes an ongoing season, not a promise."""
    return bool(re.search(r"\bchampionship\s+points?\b", quote or "", re.I)) and not PROMISE.search(quote)


def promise_quote(text):
    """The first sentence in which a story promises or announces a championship, or None."""
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", text or ""):
        if PROMISE.search(sentence) and len(sentence.strip()) >= 12:
            return sentence.strip()
    return None


def rules_for(*texts):
    """The binding scoring rules known for this story, or None. Nothing is ever invented."""
    joined = "\n".join(t for t in texts if t)
    if found := POINTS_TABLE.search(joined):
        points = tuple(int(n) for n in re.split(r"\s*[,;/]\s*", found.group(1).strip()))
        if list(points) == sorted(points, reverse=True) and len(points) >= 3:
            return {"id": "story-defined", "name": "story", "points": points, "zero": ("dnf", "dsq"),
                    "tie_break": (), "source": "points table stated in the story's own knowledge"}
    if re.search(r"riff[\s-]?racers", joined, re.I):
        return RIFF_RACERS
    return None


def same_driver(a, b):
    if a.strip().casefold() == b.strip().casefold():
        return True
    tokens_a = {t.casefold() for t in TOKEN.findall(a) if len(t) >= 3}
    tokens_b = {t.casefold() for t in TOKEN.findall(b) if len(t) >= 3}
    return bool(tokens_a and tokens_b and (tokens_a <= tokens_b or tokens_b <= tokens_a))


def driver_names(races):
    """One canonical spelling (the longest) for names that refer to the same driver."""
    names = []
    for race in races:
        for entry in race["classification"]:
            names.append(entry["driver"].strip())
    canonical = []
    for name in sorted({n for n in names if n}, key=lambda n: (-len(n), n)):
        if not any(same_driver(name, known) for known in canonical):
            canonical.append(name)
    return canonical


def clean_races(races):
    """Keep only well-formed entries. Positions come from the story text; a missing position stays missing."""
    cleaned = []
    for number, race in enumerate(races, 1):
        entries = []
        for entry in race.get("classification", []):
            if not isinstance(entry, dict) or not str(entry.get("driver", "")).strip():
                continue
            status = STATUS_WORDS.get(str(entry.get("status", "finished")).casefold(), "unknown")
            position = entry.get("position")
            position = position if isinstance(position, int) and not isinstance(position, bool) and position > 0 else None
            if status == "finished" and position is None:
                status = "unknown"
            entries.append({"driver": str(entry["driver"]).strip(), "position": position if status == "finished" else None,
                            "status": status, "quote": entry.get("quote", ""), "chapter": entry.get("chapter")})
        if entries:
            cleaned.append({"label": str(race.get("label") or f"Race {number}"), "classification": entries,
                            "chapter": race.get("chapter")})
    return cleaned


def race_points(rules, entry):
    if entry["status"] == "finished":
        points = rules["points"]
        return points[entry["position"] - 1] if entry["position"] <= len(points) else 0
    return 0


def standings(races, rules):
    """Championship table with exact points where the text settles a result and bounds where it does not.

    A named driver without a stated result in a race may have scored anything the other stated positions
    leave free. Unnamed field members may score the same way. Nothing is guessed."""
    races = clean_races(races)
    names = driver_names(races)
    table = {name: {"driver": name, "min": 0, "max": 0, "wins": 0, "positions": [], "results": [], "exact": True}
             for name in names}
    unnamed_max = 0
    for race in races:
        taken, stated = set(), {}
        for entry in race["classification"]:
            name = next(n for n in names if same_driver(entry["driver"], n))
            if entry["status"] != "unknown":
                stated[name] = entry
            if entry["position"]:
                taken.add(entry["position"])
        free = [p for index, p in enumerate(rules["points"], 1) if index not in taken] or [0]
        ceiling = max(free)
        unnamed_max += ceiling
        for name, row in table.items():
            entry = stated.get(name)
            if entry:
                points = race_points(rules, entry)
                row["min"] += points
                row["max"] += points
                row["positions"].append(entry["position"])
                row["results"].append(entry["status"] if entry["status"] != "finished" else entry["position"])
                row["wins"] += entry["position"] == 1
            else:
                row["max"] += ceiling
                row["exact"] = False
                row["positions"].append(None)
                row["results"].append("?")
    order = sorted(table.values(), key=lambda r: (-r["min"], -r["max"], r["driver"].casefold()))
    return {"table": order, "unnamed_max": unnamed_max, "races": races,
            "complete": all(r["exact"] for r in table.values()) and bool(table)}


def tie_break_key(row, places):
    """Riff Racers order: points, counts of first to last places, last classified position, stable identity."""
    counts = tuple(-sum(p == place for p in row["positions"]) for place in range(1, places + 1))
    last = next((p for p in reversed(row["positions"]) if p), 10**6)
    return (-row["min"], *counts, last, row["driver"].casefold())


def decide(table, rules, complete, unnamed_max):
    """The champion if the stated results settle it, else None with the reason."""
    if not table:
        return None, "no_results"
    leader, rest = table[0], table[1:]
    if complete:
        ranked = sorted(table, key=lambda r: tie_break_key(r, len(rules["points"])))
        if len(table) > 1 and ranked[0]["min"] == ranked[1]["min"] and not rules["tie_break"]:
            return None, "tie_without_rule"
        if ranked[0]["min"] <= unnamed_max:
            return None, "open_results"
        return ranked[0], "decided"
    others = max([r["max"] for r in rest] + [unnamed_max])
    if leader["min"] > others:
        return leader, "decided"
    return None, "open_results"


def verdict(rules, races, declared, promised):
    """Judge a story's championship against its stated results.

    declared: the champion the story names, or ''. promised: the championship is announced in the text.
    Returns {state, ...}; state is one of not_applicable, unresolved, contradiction, unverifiable, consistent."""
    result = {"promised": bool(promised), "declared": declared or "", "rules": rules["id"] if rules else None,
              "winners": {}, "champion": None}
    races = clean_races(races)
    for race in races:
        win = next((e["driver"] for e in race["classification"] if e["position"] == 1), None)
        if win:
            result["winners"][race["label"]] = win
    if not promised:
        return {**result, "state": "not_applicable"}
    if rules and races:
        board = standings(races, rules)
        champion, reason = decide(board["table"], rules, board["complete"], board["unnamed_max"])
        result.update(standings=[{k: r[k] for k in ("driver", "min", "max", "wins", "results")} for r in board["table"]],
                      complete=board["complete"], decision=reason, champion=champion["driver"] if champion else None)
    else:
        result.update(decision="rules_missing" if not rules else "no_results")
    if not declared:
        return {**result, "state": "unresolved"}
    if result["champion"]:
        return {**result, "state": "consistent" if same_driver(declared, result["champion"]) else "contradiction"}
    # The story names a champion that the stated results neither confirm nor refute, unless it is out of reach.
    if rules and races and standings(races, rules)["table"]:
        board = standings(races, rules)
        named = next((r for r in board["table"] if same_driver(declared, r["driver"])), None)
        reach = max([r["min"] for r in board["table"]] or [0])
        if named and named["max"] < reach:
            return {**result, "state": "contradiction", "decision": "out_of_reach"}
    return {**result, "state": "unverifiable"}


def describe_standings(result):
    rows = result.get("standings") or []
    parts = [f"{r['driver']} {r['min']}" + (f"–{r['max']}" if r["max"] != r["min"] else "") + " points"
             for r in rows]
    return "; ".join(parts)


def championship_issue(result):
    """(issue, correction) for a verdict that fails, in the story's report language (English diagnostics)."""
    standing = describe_standings(result)
    wins = ", ".join(f"{race}: {driver}" for race, driver in result["winners"].items()) or "none stated"
    state = result["state"]
    if state == "unresolved":
        if result["decision"] == "rules_missing":
            return ("The story announces a championship but never decides it, and no scoring rule is defined for this story. "
                    f"Individual race winners: {wins}. The last race result does not decide the championship by itself.",
                    "Author decision needed: define the scoring rule or state the championship outcome with a rule the "
                    "story establishes. Do not invent points.")
        if result["champion"]:
            return ("The story announces a championship but never states who won it. "
                    f"Individual race winners: {wins}. Under the {result['rules']} points rules the stated results give "
                    f"{standing}; the champion is {result['champion']}.",
                    f"Add a short closing passage that states the championship outcome: {result['champion']} is champion "
                    "under the stated results. Keep it in the story's voice and do not change any race result.")
        return ("The story announces a championship but never states who won it, and the stated race results do not "
                f"settle it ({standing or 'no usable results'}). Individual race winners: {wins}.",
                "Author decision needed: state every relevant race result or the final standings, then the champion.")
    if state == "contradiction":
        return (f"The story names {result['declared']} as champion, but its own stated results give {standing}"
                + (f"; the champion is {result['champion']}." if result["champion"] else ", which puts that driver out of reach.")
                + f" Individual race winners: {wins}. A race winner is not automatically the champion.",
                "Correct the championship statement to match the stated results, or correct the race results.")
    return ("", "")


# ---------------------------------------------------------------- cross-chapter writing patterns

STOCK_REACTIONS = {
    "heart pounding": r"heart (?:was )?(?:pounding|hammering|racing|thudding)|pounding heart|herz (?:raste|pochte|hämmerte)",
    "white knuckles": r"knuckles (?:\w+ )?white|white(?:ned)? knuckles|knöchel (?:\w+ )?weiß",
    "set jaw": r"jaw (?:set|tightened|clenched|tensed)|kiefer (?:mahlte|verkrampfte|spannte)",
    "held breath": r"(?:held|holding) (?:a|her|his|their) breath|breath (?:caught|hitched)|atem stockte|hielt den atem",
    "tightening frustration": r"(?:frustration|anger|fear|dread) (?:tightened|coiled|knotted)\w*",
    "unreadable look": r"(?:something|a look) (?:she|he|they) couldn[’']t (?:read|name|place)|nicht deuten",
}
SENTENCE = re.compile(r"[^\s].*?(?:[.!?]+[\"”’)]*(?=\s|$)|$)", re.S)
CONTRAST = re.compile(r"\b(?:not|nicht|kein\w*)\b[^.!?\n]{1,60}[.;—-]\s*(?:just|only|but|sondern|nur|simply)\b[^.!?\n]{0,80}[.!?]", re.I)
FLASHBACK = re.compile(r"\b(?:last (?:season|night|year)|the night (?:before|after)|she (?:had )?remembered|he (?:had )?remembered|"
                       r"letzte (?:saison|nacht)|erinnerte sich|damals)\b", re.I)


def sentences(text):
    return [m.group().strip() for m in SENTENCE.finditer(text) if len(m.group().strip()) > 2]


def narration(text):
    """Chapter prose without quoted speech, so dialogue echoes never read as repeated narration."""
    return re.sub(r"“[^”]*”|„[^“]*“|\"[^\"\n]*\"", " ", text)


def pattern_candidates(chapters, motifs=(), limit=14):
    """Repeated wording across chapters as quote-backed candidates. A model decides what is a leitmotif.

    chapters: {number: text}. Returns a list of {kind, chapter, quote, count, chapters, related} sorted by weight."""
    motif_words = [tuple(w.casefold() for w in TOKEN.findall(m)) for m in motifs if m]

    def motif(words):
        return any(m and any(words[i:i + len(m)] == m for i in range(len(words) - len(m) + 1)) for m in motif_words)

    found = []
    prose = {str(k): narration(v) for k, v in chapters.items()}
    # 1. Repeated phrases (images, descriptions, recaps): maximal word runs that occur in more than one place.
    tokens = {key: [(m.group().casefold(), m.start(), m.end()) for m in TOKEN.finditer(text)] for key, text in prose.items()}
    width = 5
    grams = defaultdict(list)
    for key, words in tokens.items():
        for i in range(len(words) - width + 1):
            gram = tuple(w for w, _, _ in words[i:i + width])
            if sum(len(w) >= 5 for w in gram) >= 2:
                grams[gram].append((key, i))
    covered = defaultdict(set)
    for gram, places in grams.items():
        if len(places) >= 2 and not (len({k for k, _ in places}) == 1 and max(i for _, i in places) - min(i for _, i in places) < 8):
            for key, i in places:
                covered[key].update(range(i, i + width))
    runs = {}
    for key, indexes in covered.items():
        ordered = sorted(indexes)
        for _, group in groupby(enumerate(ordered), lambda pair: pair[1] - pair[0]):
            span = [i for _, i in group]
            words = tuple(w for w, _, _ in tokens[key][span[0]:span[-1] + 1])
            if not motif(words):
                runs.setdefault(words, []).append((key, span[0], span[-1]))
    for words, places in sorted(runs.items(), key=lambda kv: (-len(kv[1]), -len(kv[0]))):
        if len(places) < 2 or any(words != other and " ".join(words) in " ".join(other) for other in runs):
            continue
        chosen = [prose[k][tokens[k][a][1]:tokens[k][b][2]] for k, a, b in places[:2]]
        found.append({"kind": "phrase", "chapter": places[1][0], "quote": chosen[1], "count": len(places),
                      "chapters": sorted({k for k, _, _ in places}), "related": {"chapter": places[0][0], "quote": chosen[0]}})
    # 2. Stock physical and emotional reactions across the manuscript.
    for name, pattern in STOCK_REACTIONS.items():
        hits = [(key, m) for key, text in prose.items() for m in re.finditer(pattern, text, re.I)]
        if len(hits) >= 3 or (len({k for k, _ in hits}) >= 2 and len(hits) >= 2):
            key, m = hits[1]
            found.append({"kind": "reaction", "chapter": key, "quote": m.group(), "count": len(hits),
                          "chapters": sorted({k for k, _ in hits}), "label": name,
                          "related": {"chapter": hits[0][0], "quote": hits[0][1].group()}})
    # 3. Identical sentence constructions: chains of sentences with the same first word, and the "not X, just Y" shape.
    chains = []
    for key, text in prose.items():
        run = []
        for sentence in [*sentences(text), ""]:
            head = (TOKEN.findall(sentence) or [""])[0].casefold()
            if run and head == run[0][1]:
                run.append((sentence, head))
                continue
            if len(run) >= 3:
                chains.append((key, " ".join(item[0] for item in run)))
            run = [(sentence, head)] if head else []
    if len(chains) >= 2:
        found.append({"kind": "construction", "chapter": chains[-1][0], "quote": chains[-1][1][:200], "count": len(chains),
                      "chapters": sorted({k for k, _ in chains}), "label": "chains of sentences with the same opening word",
                      "related": {"chapter": chains[0][0], "quote": chains[0][1][:200]}})
    contrast = [(key, m.group()) for key, text in prose.items() for m in CONTRAST.finditer(text)]
    if len(contrast) >= 3:
        found.append({"kind": "construction", "chapter": contrast[-1][0], "quote": contrast[-1][1], "count": len(contrast),
                      "chapters": sorted({k for k, _ in contrast}), "label": "not X, just Y",
                      "related": {"chapter": contrast[0][0], "quote": contrast[0][1]}})
    # 4. Recaps and flashbacks repeated in later chapters.
    recaps = [(key, m.group()) for key, text in prose.items() for m in FLASHBACK.finditer(text)]
    if len(recaps) >= 4 and len({k for k, _ in recaps}) >= 2:
        found.append({"kind": "recap", "chapter": recaps[-1][0], "quote": recaps[-1][1], "count": len(recaps),
                      "chapters": sorted({k for k, _ in recaps}), "related": {"chapter": recaps[0][0], "quote": recaps[0][1]}})
    found.sort(key=lambda c: (-c["count"], c["kind"]))
    return found[:limit]


def chapter_closings(chapters, size=320):
    """The last paragraph of every chapter, for the generic-ending judgment."""
    return {str(k): [p for p in re.split(r"\n\s*\n", v.strip()) if p.strip()][-1][-size:] for k, v in chapters.items() if v.strip()}


# ---------------------------------------------------------------- export package validation

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
IMAGE = re.compile(r"!\[(?P<alt>(?:[^\]\\]|\\.)*)\]\((?P<target>[^)\s]+)(?:\s+\"[^\"]*\")?\)|"
                   r"<img\b[^>]*?\bsrc=[\"'](?P<html>[^\"']+)[\"'][^>]*>", re.S)
HEADING = re.compile(r"^## (?:Kapitel|Chapter) (\d+)\s*$", re.M)
SCHEME = re.compile(r"^(?:[a-z][a-z0-9+.-]*:|//|/)", re.I)


def png_problem(data):
    """None for a complete, decodable PNG; else a short reason. Returns (reason, (width, height))."""
    if len(data) < 57 or data[:8] != PNG_SIGNATURE:
        return "not_a_png", None
    offset, header, idat, ended = 8, None, bytearray(), False
    while offset + 12 <= len(data):
        length, kind = struct.unpack_from(">I4s", data, offset)
        end = offset + 8 + length
        if end + 4 > len(data):
            return "truncated", None
        if zlib.crc32(data[offset + 4:end]) != struct.unpack_from(">I", data, end)[0]:
            return "bad_checksum", None
        body = data[offset + 8:end]
        offset = end + 4
        if kind == b"IHDR" and header is None and length == 13:
            header = struct.unpack(">IIBBBBB", body)
        elif header is None:
            return "no_header", None
        elif kind == b"IDAT":
            idat.extend(body)
        elif kind == b"IEND":
            ended = True
            break
    if header is None or not ended:
        return "truncated", None
    if offset != len(data):
        return "trailing_data", None
    width, height, depth, color, compression, filtering, interlace = header
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    if not width or not height or not channels or compression or filtering or interlace not in (0, 1):
        return "unsupported_header", None
    if not idat:
        return "no_image_data", None
    try:
        raw = zlib.decompress(bytes(idat))
    except zlib.error:
        return "undecodable", None
    if not interlace and len(raw) != height * (1 + (width * channels * depth + 7) // 8):
        return "short_image_data", None
    return None, (width, height)


def references(text):
    refs = []
    for m in IMAGE.finditer(text):
        target = m.group("target") or m.group("html")
        refs.append({"target": target, "alt": (m.group("alt") or "").replace("\\", ""), "start": m.start(),
                     "line": text.count("\n", 0, m.start()) + 1})
    return refs


def safe_target(target):
    """A package-relative path that stays inside the package, or None."""
    if SCHEME.match(target) or "\\" in target or "\x00" in target:
        return None
    parts = [p for p in target.split("#")[0].split("?")[0].split("/") if p not in ("", ".")]
    if not parts or ".." in parts:
        return None
    return "/".join(parts)


def validate_package(read, text, *, expected_chapters=None, compile_mdx=None):
    """Check every image of an exported MDX against the package.

    read(path) returns the bytes of a package file or None. text is the MDX source. expected_chapters is the
    list of chapter numbers the manuscript must illustrate (the cover is always required). compile_mdx(text)
    returns True/False, or None when no compiler is available.
    Returns {"status", "checks": [{"id","status","message", ...}]} with the worst status over all checks."""
    checks = []

    def add(identifier, status, message, **extra):
        checks.append({"id": identifier, "status": status, "message": message, **extra})

    refs = references(text)
    headings = list(HEADING.finditer(text))
    numbers = [int(h.group(1)) for h in headings]
    expected = list(expected_chapters) if expected_chapters is not None else numbers
    # Which slot does each reference belong to: before the first chapter heading = cover, else that chapter.
    slots = []
    for ref in refs:
        owner = max((i for i, h in enumerate(headings) if h.start() < ref["start"]), default=None)
        slots.append("cover" if owner is None else numbers[owner])
    seen_hash, valid_images = {}, 0
    for ref, slot in zip(refs, slots, strict=True):
        label = "Cover" if slot == "cover" else f"Kapitel {slot}"
        path = safe_target(ref["target"])
        if path is None:
            add("path", FAIL, f"{label}: '{ref['target']}' is not a relative path inside the package.",
                slot=slot, target=ref["target"], line=ref["line"])
            continue
        data = read(path)
        if data is None:
            add("exists", FAIL, f"{label}: '{path}' does not exist in the package.", slot=slot, target=path, line=ref["line"])
            continue
        if not data:
            add("exists", FAIL, f"{label}: '{path}' is empty.", slot=slot, target=path, line=ref["line"])
            continue
        problem, size = png_problem(data) if path.lower().endswith(".png") else ("unsupported_format", None)
        if problem or size is None:
            add("format", FAIL, f"{label}: '{path}' is not a complete valid PNG ({problem or 'unreadable'}).", slot=slot, target=path)
            continue
        valid_images += 1
        digest = zlib.crc32(data), len(data)
        if digest in seen_hash and seen_hash[digest] != slot:
            add("duplicate", WARNING, f"{label}: '{path}' is byte-identical to the image of another slot.", slot=slot, target=path)
        seen_hash.setdefault(digest, slot)
        if not ref["alt"].strip() and "<img" not in text[ref["start"]:ref["start"] + 4]:
            add("alt", WARNING, f"{label}: the illustration has no alt text.", slot=slot, target=path)
        add("image", PASS, f"{label}: '{path}' exists, is a complete PNG ({size[0]}×{size[1]}).", slot=slot, target=path, size=list(size))
        # The file name must belong to the slot it illustrates.
        want = "images/cover.png" if slot == "cover" else f"images/chapter-{slot:02}.png"
        if headings and path != want:
            add("mapping", FAIL, f"{label}: shows '{path}' but this slot's image is '{want}'.", slot=slot, target=path)
    if headings or expected_chapters is not None:
        required = ["cover", *expected]
        for slot in required:
            if slot not in slots:
                label = "Cover" if slot == "cover" else f"Kapitel {slot}"
                add("illustration_missing", FAIL, f"{label}: the manuscript has no illustration reference.", slot=slot)
        for slot in set(slots):
            if slots.count(slot) > 1:
                add("mapping", WARNING, f"{'Cover' if slot == 'cover' else f'Kapitel {slot}'} references more than one image.", slot=slot)
        if expected_chapters is not None and numbers != expected:
            add("chapters", FAIL, f"The manuscript's chapter headings {numbers} differ from the planned chapters {expected}.")
    else:
        add("mapping", NOT_CHECKED, "No chapter headings were found, so the image-to-chapter assignment was not checked.")
    if not refs:
        add("exists", FAIL, "The manuscript references no images at all.")
    if compile_mdx is None:
        add("mdx", NOT_CHECKED, "No MDX compiler was available.")
    else:
        ok = compile_mdx(text)
        add("mdx", PASS if ok else FAIL if ok is False else NOT_CHECKED,
            "The MDX compiles." if ok else "The MDX does not compile." if ok is False else "The MDX compiler gave no answer.")
    return {"status": worst(c["status"] for c in checks), "checks": checks, "images": valid_images}


# ---------------------------------------------------------------- the ending gate

ENDING_ITEMS = ("central_conflict_closed", "character_arcs", "consequences", "earlier_events", "finale_prepared",
                "no_open_contradictions", "story_ends")
ENDING_LABELS = {"central_conflict_closed": "the central conflict is closed", "character_arcs": "the important character arcs are comprehensible",
                 "consequences": "major decisions have consequences", "earlier_events": "important earlier events are honoured",
                 "finale_prepared": "the finale is prepared", "no_open_contradictions": "no contradiction is left unresolved",
                 "story_ends": "the story really ends, not only the last chapter"}
OPEN_ENDING = re.compile(r"\b(?:open[- ]ended|open ending|leaves? (?:it )?open|unresolved|ambiguous|ambivalent|cliffhanger|"
                         r"offenes? ende|offen(?:\s+bleiben)?|unaufgelöst|bewusst offen)\b", re.I)
# An open ending is not a defect, but contradictions and missing consequences still are.
OPEN_EXEMPT = ("central_conflict_closed", "story_ends", "finale_prepared")


def plan_allows_open(plan):
    return bool(OPEN_ENDING.search(" ".join(str(plan.get(key, "")) for key in ("ending", "resolution", "dramatic_arc"))))


def ending_row(answer, *, intended_open, quoted):
    """PASS/WARNING/FAIL/NOT CHECKED for the ending from the model's checklist.

    answer: {item: {"status": yes|partial|no, "note", "quote"}}; quoted(item) tells whether the item's quote is
    verified evidence from the manuscript. A missing item leaves the ending unchecked."""
    if not isinstance(answer, dict) or any(not isinstance(answer.get(i), dict) or answer[i].get("status") not in ("yes", "partial", "no")
                                           for i in ENDING_ITEMS):
        return {"status": NOT_CHECKED, "summary": "The ending checklist was not answered completely.", "issues": []}
    issues, status = [], PASS
    for item in ENDING_ITEMS:
        entry = answer[item]
        if entry["status"] == "yes" or (intended_open and item in OPEN_EXEMPT):
            continue
        sure = entry["status"] == "no" and quoted(item) and len(entry.get("note", "").split()) >= 4
        level = FAIL if sure and item in ("central_conflict_closed", "no_open_contradictions", "story_ends") else WARNING
        status = worst([status, level])
        issues.append({"check": "ending", "chapter": None, "quote": entry.get("quote", "") if quoted(item) else "",
                       "reason": f"Not satisfied: {ENDING_LABELS[item]}. {entry.get('note', '')}".strip(),
                       "severity": "blocking" if level == FAIL else "editorial", "status": "confirmed" if sure else "unconfirmed"})
    summary = ("The story is complete." if status == PASS and not intended_open else
               "The ending is deliberately open and its contradictions and consequences hold." if status == PASS else
               f"{len(issues)} point(s) of the ending checklist are not satisfied.")
    return {"status": status, "summary": summary, "issues": issues, "intended_open": intended_open}


# ---------------------------------------------------------------- the structured quality report

def finding_issue(finding, check):
    return {"check": check, "chapter": finding.get("chapter"), "quote": finding.get("quote", ""),
            "related_quote": finding.get("related_quote", ""), "reason": finding.get("issue", ""),
            "severity": finding.get("severity"), "status": finding.get("status"), "method": finding.get("method", "")}


def check_from_findings(findings, *, checked=True, empty="No contradiction found."):
    """PASS/WARNING/FAIL for one aspect: a confirmed blocker fails, any other live claim warns, a refuted one is ignored."""
    if not checked:
        return {"status": NOT_CHECKED, "summary": "Not checked.", "issues": []}
    live = [f for f in findings if f.get("status") != "refuted"]
    blockers = [f for f in live if f.get("severity") == "blocking" and f.get("status") == "confirmed"]
    if blockers:
        return {"status": FAIL, "summary": f"{len(blockers)} confirmed contradiction(s).",
                "issues": [finding_issue(f, "") for f in blockers]}
    if live:
        return {"status": WARNING, "summary": f"{len(live)} unconfirmed or minor observation(s).",
                "issues": [finding_issue(f, "") for f in live]}
    return {"status": PASS, "summary": empty, "issues": []}


def build_report(*, chapters, planned, gates, endings, patterns, languages, racing, images, package, completed):
    """Assemble the per-story quality report.

    chapters: receipts of the finished chapters; planned: number of planned chapters; gates: per chapter the
    continuity-gate record or None; endings/patterns/languages/racing/images/package: the whole-story results or
    None when that part did not run. Areas that did not run stay NOT CHECKED."""
    rows = {}
    rows["chapters"] = ({"status": PASS, "summary": f"{len(chapters)} of {planned} chapters finished and approved.", "issues": []}
                        if len(chapters) == planned and planned and all(c.get("status") in ("approved", "review") for c in chapters)
                        else {"status": FAIL if chapters else NOT_CHECKED, "summary": f"{len(chapters)} of {planned} chapters finished.", "issues": []})
    by_aspect = defaultdict(list)
    ran = len(gates) == planned and bool(gates) and all(g is not None for g in gates)
    for receipt in chapters:
        for finding in (receipt.get("review") or {}).get("findings", []):
            by_aspect[finding.get("aspect") or ASPECT_CATEGORY_REVERSE.get(finding.get("category"), "")].append(finding)
    for aspect, check in ASPECT_CHECK.items():
        row = check_from_findings(by_aspect.get(aspect, []), checked=ran)
        if check == "plot" and racing and racing.get("state") not in (None, "not_applicable"):
            row = merge_racing(row, racing)
        rows[check] = row
    rows["ending"] = (endings if endings else {"status": NOT_CHECKED, "summary": "The story ending was not reviewed.", "issues": []})
    hw = patterns["issues"] if patterns else []
    if patterns is None or languages is None:
        rows["human_writing"] = {"status": NOT_CHECKED, "summary": "The cross-chapter pattern audit did not run.", "issues": hw}
    else:
        status = FAIL if languages.get("blocking") else WARNING if hw or languages.get("open") else PASS
        rows["human_writing"] = {"status": status, "issues": hw + languages.get("issues", []),
                                 "summary": (f"{len(hw)} recurring pattern(s), {languages.get('open', 0)} open language note(s)."
                                             if status != PASS else "No recurring pattern or open language defect.")}
    rows["illustrations"] = images if images else {"status": NOT_CHECKED, "summary": "The illustrations were not validated.", "issues": []}
    rows["export"] = package if package else {"status": NOT_CHECKED, "summary": "The export package was not validated.", "issues": []}
    ordered = [{"id": key, "label": LABELS[key], **rows[key]} for key, _ in CHECKS]
    if racing and racing.get("state") not in (None, "not_applicable"):
        ordered.append({"id": "championship", "label": "Racing Results", **racing_row(racing)})
    overall = worst(r["status"] for r in ordered)
    if not completed and overall == PASS:
        overall = NOT_CHECKED
    return {"version": 1, "overall": overall, "checks": ordered, "completed": completed,
            "racing": racing if racing and racing.get("state") != "not_applicable" else None}


IMAGE_CHECKS = ("path", "exists", "format", "mapping", "duplicate", "alt", "image", "illustration_missing")


def package_rows(package, *, completed, error=None):
    """Illustration Validation and Export Validation rows from a package check, or NOT CHECKED rows without one."""
    if not package:
        why = f"The export stopped with {error}." if error else "The export package was not validated."
        return ({"status": NOT_CHECKED, "summary": "The illustrations were not validated.", "issues": []},
                {"status": FAIL if error else NOT_CHECKED, "summary": why, "issues": []})
    rows = []
    for names in (IMAGE_CHECKS, tuple(c["id"] for c in package["checks"] if c["id"] not in IMAGE_CHECKS)):
        mine = [c for c in package["checks"] if c["id"] in names]
        issues = [{"check": c["id"], "chapter": c.get("slot"), "quote": c.get("target", ""), "reason": c["message"],
                   "severity": "blocking" if c["status"] == FAIL else "editorial", "status": c["status"]}
                  for c in mine if c["status"] != PASS]
        status = worst([c["status"] for c in mine]) if mine else NOT_CHECKED
        rows.append({"status": status, "issues": issues, "summary": (
            f"{sum(c['status'] == PASS for c in mine)} check(s) passed." if status == PASS else
            f"{len(issues)} problem(s) found." if issues else "Not checked.")})
    illustrations, export = rows
    if not completed and export["status"] == PASS:
        export = {**export, "status": NOT_CHECKED, "summary": "The export is not completed yet."}
    return illustrations, export


ASPECT_CATEGORY_REVERSE = {"continuity": "continuity", "character": "character", "plot": "plot", "scene": "plot"}


def racing_row(racing):
    state = racing["state"]
    status = {"consistent": PASS, "unverifiable": WARNING, "unresolved": FAIL, "contradiction": FAIL}.get(state, NOT_CHECKED)
    issue, _ = championship_issue(racing) if status == FAIL else ("", "")
    summary = {"consistent": f"Champion {racing['champion']} matches the stated results.",
               "unverifiable": "The named champion cannot be verified from the stated results or rules."}.get(state, issue or "Not checked.")
    return {"status": status, "summary": summary, "issues": []}


def merge_racing(row, racing):
    mine = racing_row(racing)
    if RANK[mine["status"]] > RANK[row["status"]]:
        return {**row, "status": mine["status"], "summary": mine["summary"]}
    return row
