"""Editing pictures in the chat: private source images, a version tree, honest capability checks.

The picture engine stays the local image service (the atelier). This module only prepares what that service needs and
checks what it returns:

* ``ingest``       validates an uploaded picture by its content, removes metadata, applies the EXIF orientation and
                   stores one private PNG per picture. File names of the browser are never used as paths.
* ``fit``          chooses an output size the service accepts that keeps the aspect ratio, and says what that costs.
* ``working_*``    cut the stored original and the drawn mask to exactly that size with one shared crop box, so a mask
                   lands on the same pixels as in the editor.
* ``classify``     reads the instruction: which operation, how local, and what the local models cannot do.
* ``plan``         picks a model whose editing mode has a local verification receipt, never an unverified one.
* ``version rows`` keep every original and every variant, with parent, instruction, model, mode and parameters.
* ``measure``      checks the finished picture; it reports what it could measure and nothing else.

Pillow is optional at import time: without it the editing features report themselves as unavailable.
"""

import hashlib
import io
import json
import math
import os
import re
import time
import uuid
import warnings
from pathlib import Path

import creative_studio_imagelocal as local
import creative_studio_organizer as organizer
import creative_studio_visual as visual

try:                                    # the picture libraries of the image service; the studio itself stays stdlib-only
    from PIL import Image, ImageChops, ImageFilter, ImageOps, ImageStat
    PIL_ERROR = None
except ImportError as exc:              # pragma: no cover - exercised through ``available``
    Image = ImageChops = ImageFilter = ImageOps = ImageStat = None
    PIL_ERROR = str(exc)

ID = re.compile(r"[a-f0-9]{32}")
MAX_BYTES = int(float(os.environ.get("CREATIVE_STUDIO_IMAGE_MAX_MB", "12")) * 1024 * 1024)
MAX_PIXELS = 16_000_000                 # the limit of the image service as well
MIN_SIDE = 64
STAGE_SECONDS = 48 * 3600               # an upload that no message ever used is dropped after two days
SIDES = range(256, 1025, 64)
MAX_AREA = 1_100_000                    # the image service's limit
ASPECT_TOLERANCE = 0.02                 # a stretch below two percent is invisible; above it the original is cropped
MODES = ("img2img", "inpaint")

MIGRATION = """
CREATE TABLE image_files(id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'image', sha256 TEXT NOT NULL, width INTEGER NOT NULL,
  height INTEGER NOT NULL, bytes INTEGER NOT NULL, origin TEXT NOT NULL, name TEXT, had_alpha INTEGER NOT NULL DEFAULT 0, atelier_id TEXT, created REAL NOT NULL);
CREATE INDEX image_files_atelier ON image_files(atelier_id);
CREATE TABLE image_versions(id TEXT PRIMARY KEY, session_id TEXT NOT NULL, root_id TEXT NOT NULL, parent_id TEXT,
  kind TEXT NOT NULL, file_id TEXT, mask_id TEXT, job_id TEXT, atelier_image_id TEXT, instruction TEXT NOT NULL DEFAULT '',
  preset TEXT, model TEXT, mode TEXT, size TEXT, params TEXT NOT NULL DEFAULT '{}', checks TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'queued', error TEXT, created REAL NOT NULL, finished REAL);
CREATE INDEX image_versions_session ON image_versions(session_id, created);
CREATE INDEX image_versions_root ON image_versions(root_id, created);
CREATE INDEX image_versions_job ON image_versions(job_id);
CREATE INDEX image_versions_file ON image_versions(file_id);
"""


class ImageEditError(organizer.OrganizerError):
    """An error with a stable code the browser translates; ``detail`` is an optional sentence for the reader."""

    def __init__(self, code, status=400, detail=None):
        super().__init__(code, status)
        self.detail = detail


def available():
    """``(True, "")`` when pictures can be prepared, otherwise ``(False, reason)``."""
    return (True, "") if Image is not None else (False, "Pillow fehlt: " + str(PIL_ERROR))


def need_pillow():
    if Image is None:
        raise ImageEditError("image_tools_unavailable", 501, "Für die Bildbearbeitung wird Pillow (python3-pillow) gebraucht.")


# ---------------------------------------------------------------------------------------------------------------- store
def store_dir(data, create=True):
    path = Path(data) / "chat-images"
    if create:
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


def file_path(data, file_id):
    if not isinstance(file_id, str) or not ID.fullmatch(file_id):
        raise ImageEditError("image_not_found", 404)
    return store_dir(data, create=False) / f"{file_id}.png"


def write_private(path, raw):
    """Exclusive, durable, owner-only: an existing file is never overwritten."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def clean_name(name):
    """A label for the reader. It is never part of a path."""
    text = re.sub(r"[\x00-\x1f\x7f/\\]+", " ", str(name or "")).strip()
    return (text.rsplit(" ", 1)[-1] if len(text) > 80 and " " in text else text)[:80] or None


def ratio_label(width, height):
    """The aspect ratio as a short ratio: exact small ratios by name, anything else as a decimal."""
    divisor = math.gcd(width, height)
    a, b = width // divisor, height // divisor
    if a <= 21 and b <= 21:
        return f"{a}:{b}"
    return f"{width / height:.2f}:1" if width >= height else f"1:{height / width:.2f}"


def canonical(raw):
    """Decode a PNG, JPEG or WebP and return ``(png bytes, width, height, had_alpha)``.

    The kind of file comes from its content, never from its name or the declared type. Animated files, other formats,
    oversized pictures and decompression bombs are refused before pixels are decoded. The EXIF orientation is applied,
    all metadata (EXIF, GPS, ICC, text chunks) is dropped, transparency is composited on white.
    """
    need_pillow()
    if not raw:
        raise ImageEditError("image_empty")
    if len(raw) > MAX_BYTES:
        raise ImageEditError("image_too_large", 413)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as image:
                if image.format not in ("PNG", "JPEG", "MPO", "WEBP"):         # MPO: a camera JPEG with a second preview frame
                    raise ImageEditError("image_type_unsupported", 415)
                if image.width * image.height > MAX_PIXELS:
                    raise ImageEditError("image_dimensions_too_large", 413)
                if min(image.size) < MIN_SIDE:
                    raise ImageEditError("image_too_small")
                if image.format != "MPO" and getattr(image, "n_frames", 1) != 1:
                    raise ImageEditError("image_animated", 415)
                image.load()
                oriented = ImageOps.exif_transpose(image)
                had_alpha = oriented.mode in ("RGBA", "LA", "PA") or "transparency" in oriented.info
                rgba = oriented.convert("RGBA")
    except ImageEditError:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning, MemoryError):
        raise ImageEditError("image_invalid", 400)
    flat = Image.new("RGB", rgba.size, (255, 255, 255))
    flat.paste(rgba, mask=rgba.getchannel("A"))
    out = io.BytesIO()
    flat.save(out, format="PNG")               # a fresh image object: nothing of the original metadata survives
    return out.getvalue(), flat.width, flat.height, bool(had_alpha and rgba.getchannel("A").getextrema()[0] < 255)


def new_file(conn, data, png, width, height, *, kind="image", origin="upload", name=None, had_alpha=False, atelier_id=None):
    identifier = uuid.uuid4().hex
    store_dir(data)                                         # owner-only directory, created on first use
    write_private(file_path(data, identifier), png)
    conn.execute("INSERT INTO image_files(id,kind,sha256,width,height,bytes,origin,name,had_alpha,atelier_id,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                 (identifier, kind, hashlib.sha256(png).hexdigest(), width, height, len(png), origin, clean_name(name), int(had_alpha), atelier_id, time.time()))
    return identifier


def ingest(conn, data, raw, name=None, *, origin="upload", atelier_id=None):
    png, width, height, had_alpha = canonical(raw)
    identifier = new_file(conn, data, png, width, height, origin=origin, name=name, had_alpha=had_alpha, atelier_id=atelier_id)
    return file_info(conn, identifier)


def mask_share_of(mask_png):
    """The marked part (0..1) of a drawn mask, estimated on a small copy. Used before the model, and so the job size, is known."""
    need_pillow()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(mask_png)) as image:
                if image.format != "PNG" or image.width * image.height > MAX_PIXELS:
                    raise ImageEditError("mask_invalid")
                image.load()
                small = image.convert("RGBA")
    except ImageEditError:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImageEditError("mask_invalid")
    small.thumbnail((128, 128))
    luminance = ImageChops.multiply(small.convert("L"), small.getchannel("A")).point(lambda value: 255 if value >= 128 else 0)
    share = luminance.histogram()[255] / (luminance.width * luminance.height)
    if share < 0.0005:
        raise ImageEditError("mask_empty", 400, "Markiere zuerst die Fläche, die sich ändern soll.")
    return share


def file_info(conn, identifier):
    row = conn.execute("SELECT * FROM image_files WHERE id=?", (identifier,)).fetchone() if isinstance(identifier, str) else None
    if not row:
        raise ImageEditError("image_not_found", 404)
    return {"id": row["id"], "width": row["width"], "height": row["height"], "aspect": ratio_label(row["width"], row["height"]),
            "bytes": row["bytes"], "origin": row["origin"], "name": row["name"], "had_alpha": bool(row["had_alpha"]),
            "atelier_id": row["atelier_id"], "sha256": row["sha256"], "url": f"/api/chat-images/{row['id']}/file"}


def read_file(conn, data, identifier):
    file_info(conn, identifier)
    try:
        return file_path(data, identifier).read_bytes()
    except OSError:
        raise ImageEditError("image_not_found", 404)


def sweep(conn, data):
    """Drop uploads that no version ever used and that are older than two days. Used files are never touched."""
    cutoff = time.time() - STAGE_SECONDS
    rows = conn.execute("""SELECT id FROM image_files WHERE created<? AND id NOT IN (SELECT file_id FROM image_versions WHERE file_id IS NOT NULL)
        AND id NOT IN (SELECT mask_id FROM image_versions WHERE mask_id IS NOT NULL)""", (cutoff,)).fetchall()
    for row in rows:
        file_path(data, row["id"]).unlink(missing_ok=True)
        conn.execute("DELETE FROM image_files WHERE id=?", (row["id"],))
    return len(rows)


# ---------------------------------------------------------------------------------------------------------------- size
def parse_size(text):
    match = re.fullmatch(r"([1-9][0-9]{2,3})x([1-9][0-9]{2,3})", text) if isinstance(text, str) else None
    return (int(match[1]), int(match[2])) if match else None


def allowed_sizes(model):
    """Sizes the service accepts for a model: multiples of 64 up to 1024 plus the sizes verified for the exact local files."""
    sizes = {(w, h) for w in SIDES for h in SIDES if w * h <= MAX_AREA}
    for text in (model or {}).get("sizes") or ():
        parsed = parse_size(text)
        if parsed and all(side % 64 == 0 and 256 <= side <= 1536 for side in parsed) and parsed[0] * parsed[1] <= MAX_AREA:
            sizes.add(parsed)
    return sorted(sizes)


def fit(width, height, sizes):
    """The output size for a source of ``width`` x ``height``: nearest aspect ratio, then nearest area.

    Within two percent the source is only scaled. Beyond that it is cut to the aspect ratio of the output with one
    centred crop; ``crop.percent`` says how much of the picture area that removes. The original stays untouched.
    """
    source_ratio = width / height
    target_area = min(max(width * height, 262_144), 1_048_576)
    scored = []
    for w, h in sizes:
        error = abs(w / h - source_ratio) / source_ratio
        scored.append((0 if error <= ASPECT_TOLERANCE else error + 1, abs(math.log((w * h) / target_area)), error, w, h))
    _, _, error, w, h = min(scored)
    crop = None
    if error > ASPECT_TOLERANCE:
        if source_ratio > w / h:                    # too wide: cut the sides
            new_width = round(height * w / h)
            left = (width - new_width) // 2
            box = [left, 0, left + new_width, height]
        else:
            new_height = round(width * h / w)
            top = (height - new_height) // 2
            box = [0, top, width, top + new_height]
        kept = (box[2] - box[0]) * (box[3] - box[1]) / (width * height)
        crop = {"box": box, "percent": round((1 - kept) * 100, 1)}
    return {"size": f"{w}x{h}", "width": w, "height": h, "source_aspect": ratio_label(width, height), "output_aspect": ratio_label(w, h),
            "stretch_percent": round(error * 100, 1) if crop is None else 0.0, "crop": crop,
            "scale": round(w / ((crop["box"][2] - crop["box"][0]) if crop else width), 3)}


def working_image(png, plan):
    """The original at exactly the job size, cut with the plan's crop box. Deterministic, so it can be rebuilt at any time."""
    need_pillow()
    with Image.open(io.BytesIO(png)) as image:
        picture = image.convert("RGB")
        if plan.get("crop"):
            picture = picture.crop(tuple(plan["crop"]["box"]))
        picture = picture.resize((plan["width"], plan["height"]), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    picture.save(out, format="PNG")
    return out.getvalue()


def working_mask(mask_png, source_size, plan):
    """The drawn mask at the job size. White is the area to change.

    The mask is drawn on the whole original (any resolution with the same aspect ratio). It is cut with the same crop box
    as the picture, resized and thresholded, so the marked pixels land on the same picture content. Returns ``(png, share)``
    where ``share`` is the marked part of the picture (0..1).
    """
    need_pillow()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(mask_png)) as image:
                if image.format != "PNG" or image.width * image.height > MAX_PIXELS:
                    raise ImageEditError("mask_invalid")
                image.load()
                grey = ImageOps.exif_transpose(image).convert("RGBA")
    except ImageEditError:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImageEditError("mask_invalid")
    width, height = source_size
    if abs(grey.width / grey.height - width / height) / (width / height) > 0.015:
        raise ImageEditError("mask_size_mismatch")
    # An opaque stroke is white on black; erased parts are transparent or black: only bright, opaque pixels count.
    luminance = ImageChops.multiply(grey.convert("L"), grey.getchannel("A"))
    luminance = luminance.resize((width, height), Image.Resampling.BILINEAR) if luminance.size != (width, height) else luminance
    if plan.get("crop"):
        luminance = luminance.crop(tuple(plan["crop"]["box"]))
    luminance = luminance.resize((plan["width"], plan["height"]), Image.Resampling.BILINEAR)
    binary = luminance.point(lambda value: 255 if value >= 128 else 0)
    marked = binary.histogram()[255]
    share = marked / (binary.width * binary.height)
    if marked == 0 or share < 0.0005:
        raise ImageEditError("mask_empty", 400, "Markiere zuerst die Fläche, die sich ändern soll.")
    out = io.BytesIO()
    binary.save(out, format="PNG")
    return out.getvalue(), share


# ---------------------------------------------------------------------------------------------------------------- reading the instruction
def _re(pattern):
    return re.compile(pattern, re.I)


TRANSPARENCY = _re(r"\b(?:transparent\w*|durchsichtig\w*|freisteller\w*|freistell\w*|alpha[- ]?kanal|ohne hintergrund|cut[- ]?out|"
                   r"(?:hintergrund|background)\s+(?:entfern\w*|lösch\w*|weg\w*|remov\w*|delet\w*|eras\w*)|"
                   r"(?:entfern\w*|lösch\w*|radier\w*|remov\w*|delet\w*|eras\w*)\s+(?:bitte\s+)?(?:(?:den|der|die|das|the)\s+)?(?:gesamte[nr]?\s+|ganze[nr]?\s+|whole\s+)?(?:hintergrund|background)\b)")
QUESTION = _re(r"^\s*(?:(?:bitte\s+)?(?:was|wer|wo|wann|wie\s+viele?|welche\w*|woher|wohin|wieso|warum|kannst du erkennen|siehst du|"
               r"what|who|where|when|how many|which|why|can you see|do you see|is there|are there|ist|sind|gibt es)\b|"
               r"(?:bitte\s+)?(?:beschreib\w*|erkl[äa]r\w*|erz[äa]hl\w*|analysier\w*|describe|explain|analy[sz]e|tell me|caption))")
EDIT_VERB = _re(r"\b(?:entfern\w*|lösch\w*|radier\w*|wegmach\w*|ersetz\w*|austausch\w*|tausch\w*|ändere\w*|änder\w*|mach\w*|verwandl\w*|wandl\w*|"
                r"konvertier\w*|umgestalt\w*|gestalte\w*|korrigier\w*|repar\w*|beheb\w*|fix\w*|verbesser\w*|füg\w*|ergänz\w*|erstell\w*|"
                r"generier\w*|zeichn\w*|variant\w*|variation\w*|bearbeit\w*|remove\w*|erase\w*|delete\w*|replace\w*|swap\w*|change\w*|make\w*|"
                r"turn\w*|transform\w*|convert\w*|render\w*|add\w*|correct\w*|repair\w*|improve\w*|edit\w*|adjust\w*|create\w*|recolo\w*|"
                r"relight\w*|stylize\w*|brighten\w*|darken\w*|erhell\w*|verdunkel\w*|passe\w*|setz\w*|set)\b")
REMOVE = _re(r"\b(?:entfern\w*|lösch\w*|radier\w*|wegmach\w*|nimm\b[^.!?]{0,60}\bweg|remove\w*|erase\w*|delete\w*|get rid of|take (?:out|away)|paint out)\b")
REPLACE = _re(r"\b(?:ersetz\w*|austausch\w*|tausch\w*|replace\w*|swap\w*|substitut\w*)\b")
ADD = _re(r"\b(?:füg\w*[^.!?]{0,60}\bhinzu|ergänz\w*|add\w*|insert\w*|platzier\w*)\b")
FIX_VERB = _re(r"\b(?:korrigier\w*|repar\w*|beheb\w*|fix\w*|correct\w*|repair\w*|verbesser\w*|improve\w*)\b")
BODY = _re(r"\b(?:hände?|hand|finger\w*|gesichter?|gesicht\w*|augen|auge|zähne|zahn|ohr\w*|beine?|füße?|arme?|nase|mund|haare?|"
           r"hands?|fingers?|faces?|eyes?|teeth|ears?|legs?|feet|arms?|nose|mouth|hair|schrift|text|details?)\b")
STYLE_WORDS = _re(r"\b(?:anime\w*|manga\w*|comic\w*|cartoon\w*|aquarell\w*|watercolou?r\w*|öl(?:gemälde|farb\w*)|oil[- ]paint\w*|skizze\w*|sketch\w*|"
                  r"zeichnung\w*|drawing\w*|illustration\w*|pixel[- ]?art|pixel\w*|voxel\w*|low[- ]?poly\w*|3d\w*|foto\w*|photo\w*|"
                  r"realistisch\w*|realistic|cinematic|kino\w*|film[- ]?noir|noir|schwarz[- ]?weiß\w*|black and white|monochrom\w*|vintage|retro|"
                  r"steampunk|cyberpunk|gouache|bilderbuch\w*|storybook|graphic novel|risograph\w*|holzschnitt\w*|woodblock|tusche\w*|ink wash|"
                  r"pastell\w*|pastel\w*|stickerei\w*|embroider\w*|knet\w*|clay|papier\w*|paper[- ]?cut|gemälde\w*|painting|painterly|stil\b|style\b)\b")
STYLE_VERB = _re(r"\b(?:verwandl\w*|wandl\w*|konvertier\w*|umgestalt\w*|transform\w*|convert\w*|restyl\w*|stylize\w*|render\w*|"
                 r"(?:mach|make|turn)\w*\b[^.!?]{0,60}\b(?:zu|in|into|to|als|as|im|in the)\b)")
LIGHT = _re(r"\b(?:licht\w*|beleuchtung\w*|light\w*|schatten\w*|shadow\w*|sonnenuntergang\w*|sunset|sonnenaufgang\w*|sunrise|goldene stunde|golden hour|"
            r"nacht\w*|night\w*|tageslicht\w*|daylight|abend\w*|dämmerung\w*|dusk|dawn|wärmer\w*|kälter\w*|warm\w*|kühl\w*|cooler|cool\b|heller\w*|dunkler\w*|"
            r"brighter|darker|kontrast\w*|contrast\w*|sättigung\w*|saturat\w*|farb\w*|colou?r\w*|farbton\w*|tonung\w*|sepia|stimmung\w*|mood)\b")
VARIATION = _re(r"\b(?:variant\w*|variation\w*|alternativ\w*|noch eine\w*|another|ähnlich\w*|similar|zweite\w*|dritte\w*|second|third|andere version|new version)\b")
FOLLOW = _re(r"^\s*(?:bitte\s+)?(?:(?:und|dann|jetzt|nun|and|then)\s+)?(?:etwas|noch|mehr|weniger|ein bisschen|bisschen|leicht|stärker|schwächer|a bit|a little|slightly|more|less|even|bit)\b")
PRESERVE = _re(r"\b(?:nur|only|ausschließlich|unverändert\w*|unchanged|erhalten|bleib\w*|beibehalt\w*|keep\w*|preserv\w*|same|gleich\w*)\b")
LOCAL_HINT = _re(r"\b(?:im hintergrund|im vordergrund|links|rechts|oben|unten|in der mitte|am rand|background|foreground|left|right|top|bottom|middle|corner|ecke)\b")
RECOLOR_VERB = _re(r"\b(?:färb\w*|umfärb\w*|einfärb\w*|recolo\w*|tönen|tönt|(?:ändere\w*|änder\w*|mach\w*|verwandl\w*|wandl\w*|change\w*|make|turn|set|setz\w*|mal\w*|paint\w*|colou?r\w*))\b")
CHANGE_OBJ = _re(r"\b(?:ändere\w*|änder\w*|verändere\w*|mach\w*|verwandl\w*|wandl\w*|färb\w*|umfärb\w*|recolo\w*|change\w*|make|turn|modify|edit|bearbeite\w*|tausch\w*)\s+"
                 r"(?:bitte\s+|please\s+)?(?:(?:nur|ausschließlich|lediglich|only|just)\s+)?"
                 r"(?:(den|die|das|dem|der|einen|eine|ein|the|a|an|this|that|diese[nrms]?|mein\w*|dein\w*|sein\w*|ihr\w*)\s+)?"
                 r"([^.,;!?:]{2,80}?)(?=\s+(?:in|zu|zur|zum|auf|nach|von|mit|so|damit|rechts|links|oben|unten|im|am|to|into|from|on|at|that|which)\b|[.,;!?:]|$)")
GLOBAL_NOUN = _re(r"\b(?:bild\w*|foto\w*|aufnahme\w*|szene\w*|gesamt\w*|komplett\w*|ganz\w*|alles|alle[ns]?|stil\w*|stimmung\w*|atmosph\w*|beleuchtung\w*|licht\w*|"
                  r"farbstimmung|farben|kontrast\w*|helligkeit\w*|tageszeit\w*|wetter\w*|es|ihn|sie|dies\w*|das|image\w*|picture\w*|photo\w*|scene\w*|whole|"
                  r"entire|style\w*|mood|lighting|light|atmosphere|everything|colou?rs?|contrast|brightness|weather|time of day|it|this|that|vorlage|template|"
                  r"hochgeladene\w*|uploaded)\b")
EXCLUSIVE = _re(r"\b(?:ausschließlich|nur|lediglich|only|just|exclusively)\b")
PROTECT = _re(r"\b(?:alles andere|der rest|den rest|rest des bildes|alle anderen|sonst nichts|everything else|the rest|all other|nothing else)\b")
ROTATE = _re(r"\b(?:dreh\w*|rotier\w*|rotate\w*|turn\w*|kipp\w*)\b")
FLIP = _re(r"\b(?:spiegel\w*|flip\w*|mirror\w*)\b")
RESIZE = _re(r"\b(?:skalier\w*|verkleiner\w*|vergrößer\w*|resize\w*|scale\w*|auf\s+\d+\s*(?:%|prozent|px|pixel)|\d+\s*[x×]\s*\d+)\b|\d+\s*(?:%|prozent)")
CROP = _re(r"\b(?:zuschneid\w*|beschneid\w*|crop\w*|ausschnitt\w*|trimm\w*|schneid\w*[^.!?]{0,40}\bzu)\b")
STYLE_MODEL = (
    (_re(r"\b(?:anime\w*|manga\w*|chibi|cel[- ]shad\w*)\b"), "anima", "anime"),
    (_re(r"\b(?:pixel[- ]?art|pixel\w*|8[- ]?bit|16[- ]?bit|sprite\w*)\b"), "flux-pixel", "pixel"),
    (_re(r"\b(?:low[- ]?poly\w*|polygon\w*)\b"), "moss", "low-poly"),
    (_re(r"\b(?:foto\w*|photo\w*|realistisch\w*|realistic|fotorealistisch\w*)\b"), "moss", "photo"),
    (_re(r"\b(?:comic\w*|cartoon\w*|graphic novel)\b"), "moss", "comic"),
)
VAGUE_REPLACEMENT = _re(r"^(?:ein|eine|einen|einem|das|der|die|etwas|a|an|some|something|one|ein\s+and\w+|and\w+)\s*(?:andere\w*|differen\w*|else|other|neue\w*|new)?\s*(?:one|ones|version)?$")


def _sentences(text):
    return [part.strip() for part in re.split(r"(?<=[.!?])\s+", text.strip()) if part.strip()]


def _after(pattern, text):
    match = re.search(pattern, text, re.I)
    return match[1].strip(" ,.;:!?\"'„“") if match else ""


def _object(text):
    """The thing to remove or replace: the words after the verb up to a place word or the end of the sentence."""
    phrase = _after(r"\b(?:entfern\w*|lösch\w*|radier\w*|wegmach\w*|nimm|ersetz\w*|austausch\w*|tausch\w*|remove\w*|erase\w*|delete\w*|replace\w*|swap\w*|get rid of|take (?:out|away))\s+"
                    r"(?:bitte\s+|please\s+)?(?:(?:den|die|das|dem|der|einen|eine|ein|the|a|an|this|diese[nrms]?)\s+)?([^.,;!?]+?)"
                    r"(?=\s+(?:im|in|auf|aus|am|an|von|vom|rechts|links|durch|mit|from|in the|on the|at the|by|with|behind|hinter|neben|next|weg)\b|[.,;!?]|$)", text)
    return phrase[:80]


def _replacement(text):
    return _after(r"\b(?:durch|mit|by|with|für|for|into|zu)\s+([^.,;!?]+)", text)[:120]


def _fill(text):
    """What the reader wants there instead ("... dort soll nur Straße sein", "... stattdessen eine Wiese")."""
    return _after(r"\b(?:stattdessen|anstelle(?: davon)?|an (?:seiner|ihrer) stelle|dort soll(?:en)?|instead|in (?:its|their) place)\s*,?\s*([^.!?;]+)", text)[:160]


def _target(text):
    """The wanted look after "in", "zu", "into" ..., for a restyle such as "Verwandle das Bild in eine Anime-Illustration"."""
    return _after(r"\b(?:in|zu|into|to|als|as|im)\s+(?:(?:eine|einen|ein|an|a|the|den|die|das)\s+)?([^.,;!?]+)", text)[:120]


def _simple_operation(text):
    """A deterministic whole-picture operation, or None: ``{"kind": rotate|flip|resize|crop, ...}``. Unclear details become ``{"kind": "unclear"}``."""
    lowered = text.lower()
    if ROTATE.search(text) and re.search(r"\b(?:bild|foto|picture|image|photo|um\s+\d+|\d+\s*(?:°|grad|degrees?)|links|rechts|left|right|clockwise|uhrzeiger\w*)", lowered) \
            and not re.search(r"\b(?:turn|make)\b.*\b(?:into|to)\b", lowered):
        degrees = re.search(r"(\d{1,3})\s*(?:°|grad|degrees?)", lowered)
        if degrees:
            value = int(degrees[1]) % 360
            if re.search(r"\b(?:links|left|gegen den uhrzeigersinn|counter)", lowered) and value in (90, 270):
                value = 360 - value
        elif re.search(r"\b(?:um\s+)?(?:eine?n?\s+)?halbe[nr]?\s+(?:umdrehung|drehung)|auf den kopf|upside", lowered):
            value = 180
        elif re.search(r"\b(?:links|left|gegen den uhrzeigersinn|counter)", lowered):
            value = 270
        elif re.search(r"\b(?:rechts|right|im uhrzeigersinn|clockwise)", lowered):
            value = 90
        else:
            return {"kind": "unclear", "what": "rotate"}
        return {"kind": "rotate", "degrees": value} if value in (90, 180, 270) else {"kind": "unclear", "what": "rotate"}
    if FLIP.search(text) and re.search(r"\b(?:bild|foto|picture|image|photo|horizontal|vertikal|vertical|waagerecht|senkrecht)", lowered):
        return {"kind": "flip", "axis": "vertical" if re.search(r"vertikal|vertical|senkrecht|auf den kopf|upside", lowered) else "horizontal"}
    if CROP.search(text):
        ratio = re.search(r"(\d{1,2})\s*[:/]\s*(\d{1,2})", text)
        if ratio and int(ratio[1]) > 0 and int(ratio[2]) > 0:
            return {"kind": "crop", "aspect": [int(ratio[1]), int(ratio[2])]}
        if re.search(r"\b(?:quadrat\w*|square)\b", lowered):
            return {"kind": "crop", "aspect": [1, 1]}
        if re.search(r"\b(?:markier\w*|auswahl|ausgewählt\w*|fläche|selection|marked|mask\w*|bereich)\b", lowered):
            return {"kind": "crop", "box": True}
        return {"kind": "crop", "box": True, "ask": True}
    if RESIZE.search(text) and re.search(r"\b(?:skalier\w*|verkleiner\w*|vergrößer\w*|resize\w*|scale\w*|größe|size)\b", lowered):
        both = re.search(r"(\d{2,5})\s*[x×]\s*(\d{2,5})", text)
        percent = re.search(r"(\d{1,4})\s*(?:%|prozent)", lowered)
        width = re.search(r"(\d{2,5})\s*(?:px|pixel)?\s*(?:breite|breit|wide|width)", lowered)
        height = re.search(r"(\d{2,5})\s*(?:px|pixel)?\s*(?:höhe|hoch|high|height|tall)", lowered)
        if both:
            return {"kind": "resize", "width": int(both[1]), "height": int(both[2])}
        if percent:
            return {"kind": "resize", "percent": int(percent[1])}
        if width:
            return {"kind": "resize", "target_width": int(width[1])}
        if height:
            return {"kind": "resize", "target_height": int(height[1])}
        return {"kind": "unclear", "what": "resize"}
    return None


def _local_objects(text):
    """The things the instruction says to change ("den Becher", "das T-Shirt"), without the words that name the whole picture."""
    found = []
    for match in CHANGE_OBJ.finditer(text):
        phrase = match[2].strip(" ,.;:!?\"'„“")
        if re.match(r"(?:in|into|zu|to|als|as|auf|nach|von|mit|so|damit)\b", phrase, re.I):
            continue                                    # "Turn this into ...": "this" is the thing, and it names no part of the picture
        if (match[1] or "").lower() in ("das", "dies", "this", "that", "a", "an") and re.fullmatch(r"[a-zäöüß-]+", phrase):
            continue                                    # "Mach das schöner": a lower-case word after a pronoun is an adjective, not a thing
        if phrase and not GLOBAL_NOUN.search(phrase) and not re.fullmatch(r"(?:nur|ausschließlich|only)", phrase, re.I):
            found.append(phrase)
    return found


def classify(text):
    """What the instruction asks for. Rules only; unknown wording becomes a careful generic edit, never a guess of a new task.

    ``kind``: ``edit`` | ``describe``.
    ``operation``: transform | cutout | remove | replace | add | fix | recolor | style | lighting | variation | generic.
    ``scope``: local (needs a marked area for exact results), global, variation (keep the picture, change little).
    ``engine``: ``local`` for the deterministic operations (transform, cutout, recolor), else ``model``.
    A change aimed at a named part of the picture is local even when the sentence also mentions light, shade or colour."""
    clean = " ".join(str(text or "").split())
    if QUESTION.match(clean) and not EDIT_VERB.search(clean):
        return {"kind": "describe", "operation": "describe", "scope": "global", "engine": "none", "text": clean}
    result = {"kind": "edit", "text": clean, "object": "", "replacement": "", "target": "", "preserve": bool(PRESERVE.search(clean)),
              "style": next((label for pattern, _, label in STYLE_MODEL if pattern.search(clean)), ""), "engine": "model",
              "exclusive": bool(EXCLUSIVE.search(clean) or PROTECT.search(clean))}
    simple = _simple_operation(clean)
    if simple:
        return {**result, "operation": "transform", "scope": "global", "engine": "local", "transform": simple, "preserve": False}
    if TRANSPARENCY.search(clean):
        return {**result, "operation": "cutout", "scope": "local", "engine": "local", "preserve": False}
    place_hint = bool(LOCAL_HINT.search(clean))
    if REPLACE.search(clean):
        return {**result, "operation": "replace", "scope": "local", "object": _object(clean), "replacement": _replacement(clean)}
    if REMOVE.search(clean):
        return {**result, "operation": "remove", "scope": "local", "object": _object(clean)}
    if FIX_VERB.search(clean) and BODY.search(clean):
        return {**result, "operation": "fix", "scope": "local", "object": (BODY.search(clean) or [""])[0]}
    if ADD.search(clean):
        return {**result, "operation": "add", "scope": "local", "object": ""}
    objects = _local_objects(clean)
    color, color_word = local.parse_color(clean)
    if objects and color and RECOLOR_VERB.search(clean):
        source, source_word = local.parse_source_color(clean)
        name = re.sub(r"\s+" + re.escape(color_word) + r"\w*$", "", objects[0], flags=re.I) if color_word else objects[0]
        return {**result, "operation": "recolor", "scope": "local", "engine": "local", "object": (name or objects[0])[:80], "color": local.hex_of(color),
                "color_word": color_word, "from_color": local.hex_of(source) if source else None, "from_word": source_word}
    if objects and re.search(r"\b(?:färb\w*|umfärb\w*|einfärb\w*|recolo\w*|colou?r\w*|farbe\s+(?:ändern|wechseln))\b", clean, re.I) and not re.search(r"\b(?:farbstimmung|farben)\b", clean, re.I):
        return {**result, "operation": "recolor", "scope": "local", "engine": "local", "object": objects[0][:80], "color": None, "color_word": "", "from_color": None, "from_word": ""}
    if objects:                                                              # a named part, no colour word or no way to recolour it: a careful local edit
        return {**result, "operation": "generic", "scope": "local", "object": objects[0][:80]}
    if STYLE_WORDS.search(clean) and (STYLE_VERB.search(clean) or not LIGHT.search(clean) or re.search(r"\bstil\b|\bstyle\b", clean, re.I)):
        return {**result, "operation": "style", "scope": "global", "target": _target(clean)}
    if LIGHT.search(clean):
        return {**result, "operation": "lighting", "scope": "variation"}
    if VARIATION.search(clean):
        return {**result, "operation": "variation", "scope": "variation"}
    return {**result, "operation": "generic", "scope": "local" if place_hint else "global"}


# ---------------------------------------------------------------------------------------------------------------- presets
def catalog_presets(catalog):
    """The optional styles an edit can use: the service's own style presets and the studio's visual profiles.

    A preset never selects editing by itself: ``available`` says whether some installed model has a verified editing mode
    for it, and ``model`` names the model a profile needs. Nothing here claims that every preset can edit pictures."""
    models = {m["id"]: m for m in (catalog or {}).get("models", []) if isinstance(m, dict) and "id" in m}
    recipes = {r["id"]: r for r in (catalog or {}).get("recipes", []) if isinstance(r, dict) and "id" in r}
    out = []
    for item in (catalog or {}).get("presets", []):
        if isinstance(item, dict) and item.get("id") not in (None, "none"):
            out.append({"kind": "atelier", "id": item["id"], "name": item.get("name", item["id"]), "style": item.get("suffix", ""),
                        "negative": item.get("negative", ""), "model": None, "tip": item.get("tip", "")})
    for key, (name, model, recipe, description) in visual.TEMPLATES.items():
        style = (recipes.get(recipe) or {}).get("style") or description
        out.append({"kind": "profile", "id": key, "name": name, "style": style, "negative": "", "model": model, "tip": description})
    for item in out:
        verified = [mode for mode in MODES if _usable(models.get(item["model"]), mode)] if item["model"] else \
            [mode for mode in MODES if any(_usable(model, mode) for model in models.values())]
        item["verified_modes"] = verified
        item["available"] = bool(verified)
        if not verified:
            item["reason"] = ("Das Modell %s ist nicht installiert oder hat keinen lokal verifizierten Bearbeitungsmodus."
                              % (models.get(item["model"], {}).get("name") or item["model"])) if item["model"] else \
                "Kein installiertes Modell hat einen lokal verifizierten Bearbeitungsmodus."
    return out


def find_preset(catalog, preset):
    if not preset:
        return None
    if not isinstance(preset, dict) or preset.get("kind") not in ("atelier", "profile") or not isinstance(preset.get("id"), str):
        raise ImageEditError("preset_invalid")
    found = next((item for item in catalog_presets(catalog) if item["kind"] == preset["kind"] and item["id"] == preset["id"]), None)
    if not found:
        raise ImageEditError("preset_unknown", 404, "Dieses Preset gibt es im aktuellen Atelier-Katalog nicht.")
    return found


# ---------------------------------------------------------------------------------------------------------------- models
def _usable(model, mode):
    """Installed, offers the mode, and the local verification receipt for the exact files lists it."""
    return bool(model and model.get("installed") and mode in (model.get("modes") or ()) and mode in (model.get("verified_modes") or ()))


def usable_models(catalog, mode):
    return [model for model in (catalog or {}).get("models", []) if isinstance(model, dict) and _usable(model, mode)]


PREFERENCE = ("moss", "z-image", "anima", "z-image-turbo", "flux-pixel")
HINT_REASON = {"anime": "Anime-Look", "pixel": "Pixel-Look", "low-poly": "Low-Poly-Look", "photo": "fotografischer Look", "comic": "Comic-Look"}


def choose_model(catalog, mode, *, requested=None, profile_model=None, style_hint=None, source_model=None):
    """``(model, reason)``. Raises ``ImageEditError`` with a reason when the mode is not verified for the wanted model.

    Order: the model the user named, the model a chosen visual profile needs, the look named in the instruction, the model
    that made the source picture, the loaded model, then a fixed preference. A model without a verification receipt for the
    mode is never chosen and never switched on silently."""
    models = {m["id"]: m for m in (catalog or {}).get("models", []) if isinstance(m, dict) and "id" in m}
    usable = {m["id"]: m for m in usable_models(catalog, mode)}
    if requested:
        if requested not in models:
            raise ImageEditError("model_unknown", 404)
        if requested not in usable:
            raise ImageEditError("model_mode_unverified", 409, f"{models[requested].get('name', requested)} hat {mode} lokal nicht verifiziert oder ist nicht installiert.")
        return usable[requested], "von dir gewählt"
    if profile_model:
        if profile_model not in usable:
            name = models.get(profile_model, {}).get("name", profile_model)
            raise ImageEditError("preset_model_unverified", 409, f"Das gewählte Preset braucht {name}. Dafür ist {mode} lokal nicht verifiziert oder das Modell fehlt.")
        return usable[profile_model], "vom gewählten Preset vorgegeben"
    if style_hint and style_hint[0] in usable:
        return usable[style_hint[0]], "passt zum genannten Stil (" + HINT_REASON.get(style_hint[1], style_hint[1]) + ")"
    if source_model in usable:
        return usable[source_model], "das Modell, das die Vorlage erzeugt hat"
    loaded = next((m for m in usable.values() if m.get("loaded") and m["id"] != "flux-pixel"), None)
    if loaded:
        return loaded, "bereits geladen, kein Modellwechsel nötig"
    for name in PREFERENCE:
        if name in usable and name != "flux-pixel":
            return usable[name], "erstes installiertes Modell mit geprüftem " + mode
    if "flux-pixel" in usable:
        return usable["flux-pixel"], "einziges Modell mit geprüftem " + mode
    raise ImageEditError("no_verified_model", 409, f"Kein installiertes Modell hat den Modus {mode} lokal verifiziert.")


# ---------------------------------------------------------------------------------------------------------------- plan
def _strength(model, kind, preserve):
    """A strength only for models whose editing settings include one. 0 = keep the picture, 1 = ignore it."""
    base = ((model.get("edit") or {}).get("strength"))
    if not isinstance(base, (int, float)):
        return None
    value = {"remove": 0.95, "replace": 0.95, "add": 0.9, "fix": 0.8, "local": 0.85,
             "style": base, "lighting": base * (0.5 if preserve else 0.6), "variation": base * 0.6, "generic": base * 0.8}.get(kind, base)
    return round(min(1.0, max(0.2, value)), 2)


def _prompt(info, operation):
    text = info["text"].rstrip(" .!?;:")                    # the scaffolding below adds its own full stops
    if operation == "remove":
        # Measured on the real model (6 seeds): this wording removed the object every time; "the same scene ... nothing added" did not.
        fill = _fill(text)
        return (fill + ", " if fill else "") + "an empty, out-of-focus background that continues the surrounding scene, only ground, walls or sky, no objects, no people, no animals, no vehicles"
    if operation == "replace":
        replacement = info.get("replacement") or ""
        base = replacement if replacement and not VAGUE_REPLACEMENT.match(replacement) else (
            f"a different {info['object']}" if info.get("object") and not replacement else text)
        return f"{base}, blending naturally into the scene, matching light, perspective and style"
    if operation == "fix":
        return f"{info.get('object') or 'the detail'} drawn correctly and cleanly, natural proportions, same style as the rest of the picture"
    if operation == "add":
        return f"{text}, blending naturally into the scene, matching light, perspective and style"
    if operation == "style":
        return f"{info.get('target') or text}. Keep the same subjects, pose and composition."
    if operation in ("lighting", "variation"):
        return f"{text}. Keep the same subjects, composition and style; change only what is described."
    return f"{text}. Keep the subjects and composition."


LOCAL_MODEL = {"id": "local", "name": "Lokale Bildverarbeitung"}


def resolve_transform(op, width, height):
    """Fill in what an operation leaves open (percentages, one side) and say what size comes out. Raises ``transform_unclear``."""
    kind = op["kind"]
    if kind == "unclear":
        raise ImageEditError("transform_unclear", 422)
    if kind == "rotate":
        return {**op, "out": (height, width) if op["degrees"] in (90, 270) else (width, height)}
    if kind == "flip":
        return {**op, "out": (width, height)}
    if kind == "resize":
        if "percent" in op:
            if not 1 <= op["percent"] <= 800:
                raise ImageEditError("transform_size_invalid", 422)
            new = (max(1, round(width * op["percent"] / 100)), max(1, round(height * op["percent"] / 100)))
        elif "target_width" in op:
            new = (op["target_width"], max(1, round(height * op["target_width"] / width)))
        elif "target_height" in op:
            new = (max(1, round(width * op["target_height"] / height)), op["target_height"])
        else:
            new = (op["width"], op["height"])
        if not (16 <= new[0] <= 8192 and 16 <= new[1] <= 8192 and new[0] * new[1] <= MAX_PIXELS):
            raise ImageEditError("transform_size_invalid", 422)
        return {"kind": "resize", "width": new[0], "height": new[1], "out": new}
    if kind == "crop":
        if op.get("aspect"):
            aw, ah = op["aspect"]
            if width * ah > height * aw:
                new = (round(height * aw / ah), height)
            else:
                new = (width, round(width * ah / aw))
            return {**op, "out": new}
        return {**op, "out": None}                                   # the mask decides
    raise ImageEditError("transform_unclear", 422)


def _plan_local(info, source, mask_share, overrides):
    """A plan for the deterministic operations: no model, no GPU, no catalog. Returns a plan, ``{"needs": ...}`` or ``{"refused": ...}``."""
    ok, _ = local.available()
    operation = info["operation"]
    if not ok:
        return {"refused": "local_tools_unavailable", "info": info}
    width, height = source["width"], source["height"]
    fit_info = {"size": f"{width}x{height}", "width": width, "height": height, "source_aspect": ratio_label(width, height), "output_aspect": ratio_label(width, height),
                "stretch_percent": 0.0, "crop": None, "scale": 1.0}
    details = {}
    if operation == "transform":
        op = info["transform"]
        if op["kind"] == "crop" and op.get("box") and mask_share is None:
            return {"needs": "mask", "info": info, "operation": operation, "purpose": "crop"}
        op = resolve_transform(op, width, height)
        details = {"transform": {key: value for key, value in op.items() if key != "out"}}
        out = op["out"] or (width, height)
        mode = "transform"
        label = {"rotate": "Drehen", "flip": "Spiegeln", "resize": "Skalieren", "crop": "Zuschneiden"}[op["kind"]]
    else:
        if mask_share is None:
            return {"needs": "mask", "info": info, "operation": operation, "purpose": "keep" if operation == "cutout" else "recolor"}
        out, mode, label = (width, height), operation, "Freistellen" if operation == "cutout" else "Farbe ändern"
        if operation == "recolor":
            target = local.clean_hex(overrides.get("color")) or (local.parse_color(info["color"])[0] if info.get("color") else None)
            if not target:
                return {"needs": "color", "info": info, "operation": operation}
            source_color = local.clean_hex(info.get("from_color")) if info.get("from_color") else None
            details = {"color": local.hex_of(target), "color_word": info.get("color_word") or None,
                       "from_color": local.hex_of(source_color) if source_color else None, "from_word": info.get("from_word") or None}
    fit_info.update({"size": f"{out[0]}x{out[1]}", "width": out[0], "height": out[1], "output_aspect": ratio_label(*out)})
    return {"info": info, "operation": operation, "engine": "local", "scope": "local" if operation in ("recolor", "cutout") else "global", "mode": mode,
            "model": LOCAL_MODEL["id"], "model_name": LOCAL_MODEL["name"], "model_reason": "deterministische Bildverarbeitung, kein Bildmodell nötig",
            "label": label, "prompt": "", "negative_prompt": "", "strength": None, "feather": 3 if operation == "recolor" else 2 if operation == "cutout" else None,
            "size": fit_info["size"], "fit": fit_info, "preset": None, "notes": [], "mask_share": round(mask_share, 4) if mask_share is not None else None,
            "local_requested": False, "local": details, "source_size": f"{width}x{height}"}


def plan(text, *, catalog, source, mask_share=None, preset=None, scope=None, overrides=None):
    """Turn an instruction and a source picture into everything the editing job needs, or an honest refusal.

    ``source`` is ``{"width", "height", "model"}`` of the picture to edit (``model`` only if the service made it).
    ``mask_share`` is the marked part (0..1) when an area was drawn; a drawn area always means ``inpaint``.
    ``scope`` (``global`` / ``variation`` / ``local``) overrides the reading of the instruction.
    Returns ``{"refused": code, ...}``, ``{"needs": "mask", ...}`` or a complete plan."""
    overrides = overrides or {}
    info = classify(text)
    if info["kind"] == "describe":
        return {"refused": "description_unavailable", "info": info}
    if scope not in (None, "auto", "global", "variation", "local"):
        raise ImageEditError("scope_invalid")
    explicit_global = scope in ("global", "variation")
    if info["engine"] == "local" and not (explicit_global and info["operation"] == "recolor"):
        return _plan_local(info, source, mask_share, overrides)
    chosen = find_preset(catalog, preset)
    effective = info["scope"] if scope in (None, "auto") else scope
    operation = info["operation"]
    local = mask_share is not None or effective == "local"
    if local and mask_share is None:
        return {"needs": "mask", "info": info, "operation": operation}
    mode = "inpaint" if mask_share is not None else "img2img"
    if mask_share is not None:
        key = operation if operation in ("remove", "replace", "fix", "add") else "local"
    else:
        key = "generic" if operation in ("remove", "replace", "fix", "add") else operation   # a local edit forced global: only a careful change
    style_hint = next(((model, label) for pattern, model, label in STYLE_MODEL if pattern.search(info["text"])), None) if operation == "style" and not chosen else None
    model, reason = choose_model(catalog, mode, requested=overrides.get("model"), profile_model=chosen["model"] if chosen else None,
                                 style_hint=style_hint, source_model=source.get("model"))
    sizes = allowed_sizes(model)
    if overrides.get("size"):
        wanted = parse_size(overrides["size"])
        if not wanted or wanted not in sizes:
            raise ImageEditError("size_invalid", 400, "Diese Größe nimmt das Modell nicht an.")
        sizes = [wanted]
    geometry = fit(source["width"], source["height"], sizes)
    prompt = overrides.get("prompt") or _prompt(info, "add" if key == "local" else key)
    if chosen and chosen["style"]:
        prompt = f"{prompt.rstrip('.')}. {chosen['style']}"
    negatives = []
    if operation == "remove" and info.get("object"):
        negatives.append(info["object"])
    if chosen and chosen.get("negative"):
        negatives.append(chosen["negative"])
    negative = overrides.get("negative_prompt", ", ".join(negatives)) if model.get("negative") else ""
    strength = overrides.get("strength") if isinstance(overrides.get("strength"), (int, float)) else _strength(model, key, info["preserve"])
    if strength is not None and not (isinstance((model.get("edit") or {}).get("strength"), (int, float))):
        strength = None
    if strength is not None:
        strength = round(min(1.0, max(0.0, float(strength))), 2)
    feather = overrides.get("feather", 8)
    if type(feather) is not int or not 0 <= feather <= 32:
        raise ImageEditError("feather_invalid")
    notes = []
    if operation == "fix":
        notes.append("anatomy_unchecked")
    if info["preserve"] and mask_share is None:
        notes.append("preserve_unguaranteed")
    if mode == "img2img" and info["scope"] == "local":
        notes.append("local_without_mask")
    if geometry["crop"]:
        notes.append("cropped")
    elif geometry["stretch_percent"] > 0.5:
        notes.append("stretched")
    if geometry["scale"] > 1.25:
        notes.append("upscaled")
    return {"info": info, "operation": operation, "engine": "model", "scope": "local" if mask_share is not None else effective, "mode": mode,
            "model": model["id"], "model_name": model.get("name", model["id"]), "model_reason": reason, "prompt": prompt[:2800],
            "negative_prompt": negative[:2000], "strength": strength, "feather": feather if mode == "inpaint" else None,
            "size": geometry["size"], "fit": geometry, "preset": {"kind": chosen["kind"], "id": chosen["id"], "name": chosen["name"]} if chosen else None,
            "notes": notes, "mask_share": round(mask_share, 4) if mask_share is not None else None,
            "local_requested": mask_share is None and info["scope"] == "local"}


def atelier_request(plan_, *, seed, image_id=None, mask_id=None):
    """The job body for the service's ``/studio/api/jobs``: exactly the fields its validator knows."""
    request = {"model": plan_["model"], "mode": plan_["mode"], "prompt": plan_["prompt"], "size": plan_["size"], "seed": seed,
               "preset": plan_["preset"]["id"] if plan_["preset"] and plan_["preset"]["kind"] == "atelier" else "none"}
    if plan_["negative_prompt"]:
        request["negative_prompt"] = plan_["negative_prompt"]
    if plan_["strength"] is not None:
        request["strength"] = plan_["strength"]
    if plan_["mode"] == "inpaint":
        request["feather"] = plan_["feather"]
    if image_id:
        request["image_id"] = image_id
    if mask_id:
        request["mask_id"] = mask_id
    return request


# ---------------------------------------------------------------------------------------------------------------- versions
VERSION_COLUMNS = frozenset(("session_id", "root_id", "parent_id", "kind", "file_id", "mask_id", "job_id", "atelier_image_id", "instruction", "preset",
                             "model", "mode", "size", "params", "checks", "state", "error", "created", "finished", "id"))


def add_version(conn, *, session_id, kind, parent=None, **values):
    if set(values) - VERSION_COLUMNS:                       # column names are never taken from outside this module's callers
        raise ValueError("unknown version column")
    identifier = values.pop("id", None) or uuid.uuid4().hex
    root = (conn.execute("SELECT root_id FROM image_versions WHERE id=?", (parent,)).fetchone()["root_id"]) if parent else identifier
    columns = {"id": identifier, "session_id": session_id, "root_id": root, "parent_id": parent, "kind": kind, "created": time.time(), **values}
    for key in ("params", "checks"):
        if key in columns and not isinstance(columns[key], str):
            columns[key] = json.dumps(columns[key], ensure_ascii=False)
    conn.execute(f"INSERT INTO image_versions({','.join(columns)}) VALUES({','.join('?' * len(columns))})", tuple(columns.values()))
    return identifier


def root_for_file(conn, session_id, file_id):
    """The version a stored file is the original of in this chat, so editing it again makes a sibling, not a second original."""
    row = conn.execute("SELECT * FROM image_versions WHERE session_id=? AND file_id=? AND kind IN ('original','generated') ORDER BY created LIMIT 1",
                       (session_id, file_id)).fetchone()
    return row


def labels(rows):
    """``Original`` and ``Variante 1``, ``Variante 1.1`` ... in creation order; failed or cancelled attempts get no number."""
    children = {}
    for row in sorted(rows, key=lambda item: (item["created"], item["id"])):
        if row["parent_id"] and row["state"] not in ("failed", "cancelled"):
            children.setdefault(row["parent_id"], []).append(row["id"])
    names = {}

    def walk(identifier, prefix):
        for index, child in enumerate(children.get(identifier, []), 1):
            names[child] = f"{prefix}.{index}" if prefix else str(index)
            walk(child, names[child])
    for row in rows:
        if not row["parent_id"]:
            walk(row["id"], "")
    return {identifier: ("Variante " + number) for identifier, number in names.items()}


STATES = {"waiting_gpu": "waiting", "submitting": "waiting", "queued": "waiting", "loading": "running", "generating": "running",
          "running": "running", "validating": "running", "completed": "completed", "failed": "failed", "cancelled": "cancelled"}


def public(row, names, job=None):
    """One version for the browser. The job's current state wins over the stored one while the job is unfinished."""
    params = json.loads(row["params"] or "{}")
    if row["kind"] in ("original", "generated"):
        state = "original"
    elif row["state"] in ("completed", "failed", "cancelled"):
        state = row["state"]
    elif job:
        state = STATES.get(job["state"], "waiting")
    else:
        state = STATES.get(row["state"], "waiting")
    atelier = row["atelier_image_id"]
    url = f"/api/chat-images/{row['file_id']}/file" if row["file_id"] else f"/api/images/files/{atelier}" if atelier else None   # a composed or local result lives in the private store
    plan = params.get("plan") or {}
    mask_full = params.get("mask_full_id")
    label = "Original" if not row["parent_id"] else names.get(row["id"], "Versuch")
    if row["kind"] == "generated" and not row["parent_id"]:
        label = "Original (erzeugtes Bild)"
    return {"id": row["id"], "root_id": row["root_id"], "parent_id": row["parent_id"], "kind": row["kind"], "label": label, "state": state,
            "session_id": row["session_id"], "instruction": row["instruction"], "preset": json.loads(row["preset"]) if row["preset"] else None,
            "model": row["model"], "mode": row["mode"], "size": row["size"], "params": params, "checks": json.loads(row["checks"] or "[]"),
            "job_id": row["job_id"], "atelier_image_id": atelier, "file_id": row["file_id"], "mask_id": row["mask_id"], "url": url,
            "engine": plan.get("engine") or ("model" if row["kind"] == "edit" else None), "validation": params.get("validation"),
            "mask_url": f"/api/chat-images/{mask_full}/file" if mask_full else None,
            "gallery_url": f"/api/images/files/{atelier}" if atelier and row["file_id"] and row["kind"] == "edit" else None,
            "error": row["error"], "created": row["created"], "finished": row["finished"],
            "download": re.sub(r"[^A-Za-z0-9._-]+", "-", label.lower()).strip("-") + ".png"}


def chat_versions(conn, session_id, jobs):
    """Every version of a chat. ``jobs`` maps job id -> job row so the live state of running jobs shows."""
    rows = conn.execute("SELECT * FROM image_versions WHERE session_id=? ORDER BY created, id", (session_id,)).fetchall()
    names = labels(rows)
    return [public(row, names, jobs.get(row["job_id"])) for row in rows]


# ---------------------------------------------------------------------------------------------------------------- measuring
def _diff(first, second, threshold):
    """The share of pixels whose largest channel difference exceeds ``threshold``."""
    gap = ImageChops.difference(first.convert("RGB"), second.convert("RGB")).convert("L").point(lambda value: 255 if value > threshold else 0)
    return gap, gap.histogram()[255] / (gap.width * gap.height)


def measure(result_png, source_png, plan_, mask_png=None):
    """Checks of a finished edit that need pixels. Every entry says what was measured; nothing is assumed.

    Returns a list of ``{id, state, text}`` with ``state`` in ``ok`` | ``warn`` | ``fail`` | ``info``."""
    out = []
    if Image is None:
        return [{"id": "pixels", "state": "info", "text": "Die Pixelprüfung ist nicht verfügbar (Pillow fehlt)."}]
    try:
        with Image.open(io.BytesIO(result_png)) as opened:
            opened.load()
            result = opened.convert("RGB")
            had_alpha = opened.mode in ("RGBA", "LA")
        with Image.open(io.BytesIO(source_png)) as opened:
            source = opened.convert("RGB")
    except (OSError, ValueError):
        return [{"id": "decode", "state": "fail", "text": "Das Ergebnis lässt sich nicht als Bild lesen."}]
    out.append({"id": "decode", "state": "ok", "text": f"Bilddatei lesbar ({result.width}×{result.height}, PNG)"})
    wanted = (plan_["fit"]["width"], plan_["fit"]["height"])
    out.append({"id": "dimensions", "state": "ok" if result.size == wanted else "fail",
                "text": f"Größe stimmt mit dem Auftrag überein ({wanted[0]}×{wanted[1]})" if result.size == wanted
                else f"Größe weicht ab: {result.width}×{result.height} statt {wanted[0]}×{wanted[1]}"})
    spread = ImageStat.Stat(result.convert("L")).stddev[0]
    out.append({"id": "blank", "state": "ok" if spread >= 2 else "fail",
                "text": "Das Bild ist nicht leer" if spread >= 2 else "Das Bild ist praktisch einfarbig"})
    if source.size != result.size:
        source = source.resize(result.size, Image.Resampling.LANCZOS)
    _, changed = _diff(result, source, 24)
    percent = changed * 100
    if plan_["mode"] == "inpaint" and mask_png:
        with Image.open(io.BytesIO(mask_png)) as opened:
            mask = opened.convert("L")
        if mask.size != result.size:
            mask = mask.resize(result.size, Image.Resampling.NEAREST)
        reach = max(2, int(plan_.get("feather") or 0) * 3 + 2)
        near = mask.filter(ImageFilter.GaussianBlur(reach)).point(lambda value: 255 if value > 0 else 0)   # the mask plus a safe margin
        outside = ImageChops.invert(near)
        gap, _ = _diff(result, source, 2)
        stray = ImageChops.multiply(gap, outside).histogram()[255]
        area = outside.histogram()[255]
        out.append({"id": "outside_mask", "state": "ok" if stray == 0 else "warn",
                    "text": (f"Außerhalb der Markierung unverändert (0 von {area:,} Pixeln weichen ab)".replace(",", ".") if stray == 0
                             else f"Außerhalb der Markierung weichen {stray:,} Pixel ab".replace(",", "."))})
        marked = mask.histogram()[255] / (mask.width * mask.height)
        out.append({"id": "mask_scale", "state": "ok", "text": f"Markierung auf {result.width}×{result.height} abgebildet ({marked * 100:.1f} % der Fläche)"})
        inside = ImageChops.multiply(_diff(result, source, 24)[0], mask).histogram()[255] / max(1, mask.histogram()[255])
        out.append({"id": "inside_mask", "state": "ok" if inside >= 0.05 else "warn",
                    "text": f"In der Markierung wurden {inside * 100:.0f} % der Pixel deutlich verändert" if inside >= 0.05
                    else "In der markierten Fläche hat sich kaum etwas verändert. Eine höhere Stärke oder ein anderer Seed kann helfen."})
    else:
        if percent < 0.3:
            out.append({"id": "changed", "state": "warn", "text": "Das Ergebnis weicht kaum von der Vorlage ab. Die Anweisung wurde vermutlich nicht umgesetzt; eine höhere Stärke oder ein anderer Seed kann helfen."})
        elif plan_["scope"] == "local" or plan_.get("local_requested"):
            out.append({"id": "changed", "state": "warn" if percent > 45 else "info",
                        "text": f"{percent:.0f} % der Fläche wurden deutlich verändert. Die Anweisung war lokal, ohne Markierung kann das Modell auch andere Bereiche ändern."
                        if percent > 45 else f"{percent:.0f} % der Fläche wurden deutlich verändert."})
        else:
            out.append({"id": "changed", "state": "info", "text": f"{percent:.0f} % der Fläche wurden deutlich verändert."})
    if had_alpha:
        out.append({"id": "alpha", "state": "info", "text": "Das Ergebnis hat einen Alpha-Kanal."})
    return out


def result_checks(gallery, plan_, image_id, upload_id, mask_upload_id):
    """Checks that follow from what the service recorded about the finished job: right template, right mode, right model."""
    request = (gallery or {}).get("request") or {}
    out = []
    if request:
        out.append({"id": "mode", "state": "ok" if request.get("mode") == plan_["mode"] else "fail",
                    "text": f"Bearbeitungsmodus {request.get('mode')} ausgeführt" if request.get("mode") == plan_["mode"]
                    else f"Der Dienst führte {request.get('mode')} statt {plan_['mode']} aus"})
        out.append({"id": "template", "state": "ok" if request.get("image_id") == upload_id else "fail",
                    "text": "Die hochgeladene Vorlage wurde verwendet" if request.get("image_id") == upload_id else "Der Dienst nutzte eine andere Vorlage als erwartet"})
        if plan_["mode"] == "inpaint":
            out.append({"id": "mask_used", "state": "ok" if request.get("mask_id") == mask_upload_id else "fail",
                        "text": "Die übergebene Maske wurde verwendet" if request.get("mask_id") == mask_upload_id else "Der Dienst nutzte eine andere Maske"})
        out.append({"id": "model", "state": "ok" if request.get("model") == plan_["model"] else "warn",
                    "text": f"Modell {request.get('model')}" if request.get("model") == plan_["model"] else f"Modell {request.get('model')} statt {plan_['model']}"})
    return out
