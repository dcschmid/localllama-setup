"""Deterministic picture operations of the Creative Studio: no model, no GPU, no guessing.

A request that only changes a named part of a picture (a mug, a shirt) must not make a generative model redraw the rest.
The operations here work on the stored original at its own resolution and take a drawn mask:

* ``recolor``    moves the colour of the marked pixels to a wanted colour and keeps their light and shade.
* ``cutout``     keeps the marked subject and makes everything else transparent (a real alpha channel).
* ``transform``  rotates, mirrors, resizes or crops the whole picture.

Every result is composed with the original through the mask: a pixel the mask does not mark is copied from the original byte
for byte. The only transition zone is an inward feather *inside* the marked area. ``verify_*`` re-measures the finished file
instead of trusting the code that produced it.

NumPy and Pillow are optional at import time. Without them these operations report themselves as unavailable.
"""

import colorsys
import io
import math
import re
import warnings

import creative_studio_organizer as organizer

try:
    import numpy as np
except ImportError as exc:              # pragma: no cover - exercised through ``available``
    np = None
    NUMPY_ERROR = str(exc)
else:
    NUMPY_ERROR = None
try:
    from PIL import Image, ImageChops, ImageFilter, ImageOps
    PIL_ERROR = None
except ImportError as exc:              # pragma: no cover
    Image = ImageChops = ImageFilter = ImageOps = None
    PIL_ERROR = str(exc)

MAX_PIXELS = 16_000_000


class LocalEditError(organizer.OrganizerError):
    """A refusal with a stable code the browser translates; ``detail`` is an optional sentence for the reader."""

    def __init__(self, code, status=400, detail=None):
        super().__init__(code, status)
        self.detail = detail


def available():
    """``(True, "")`` when the local operations can run, else ``(False, reason)``."""
    if Image is None:
        return False, "Pillow fehlt: " + str(PIL_ERROR)
    if np is None:
        return False, "NumPy fehlt: " + str(NUMPY_ERROR)
    return True, ""


def _need():
    ok, reason = available()
    if not ok:
        raise LocalEditError("local_tools_unavailable", 501, "Für die lokale Bildbearbeitung wird python3-numpy gebraucht." if np is None else reason)


# ---------------------------------------------------------------------------------------------------------------- colours
# Colour words as sRGB. A modifier ("hell", "dunkel", "kräftig", "sonnen") moves the lightness or the saturation of the base.
COLORS = {
    "gelb": (255, 214, 10), "sonnengelb": (255, 204, 0), "zitronengelb": (250, 230, 20), "gold": (212, 175, 55), "golden": (212, 175, 55),
    "orange": (255, 140, 0), "rot": (210, 30, 30), "karminrot": (190, 20, 50), "bordeaux": (110, 20, 40), "rosa": (245, 150, 190),
    "pink": (240, 60, 160), "magenta": (210, 20, 150), "lila": (140, 70, 200), "violett": (125, 55, 190), "purpur": (130, 40, 130),
    "blau": (30, 80, 220), "dunkelblau": (20, 40, 120), "hellblau": (120, 180, 240), "himmelblau": (110, 190, 245), "marineblau": (20, 35, 90),
    "türkis": (30, 190, 190), "cyan": (0, 200, 220), "grün": (40, 170, 60), "dunkelgrün": (20, 90, 40), "hellgrün": (140, 215, 110),
    "limettengrün": (150, 215, 30), "olivgrün": (110, 120, 40), "mint": (150, 230, 190), "braun": (120, 75, 40), "beige": (225, 205, 165),
    "schwarz": (20, 20, 20), "weiß": (245, 245, 245), "grau": (128, 128, 128), "hellgrau": (190, 190, 190), "dunkelgrau": (70, 70, 70),
    "silber": (192, 192, 200), "silbern": (192, 192, 200), "kupfer": (184, 115, 51),
    "yellow": (255, 214, 10), "red": (210, 30, 30), "blue": (30, 80, 220), "green": (40, 170, 60), "purple": (140, 70, 200),
    "violet": (125, 55, 190), "brown": (120, 75, 40), "black": (20, 20, 20), "white": (245, 245, 245), "gray": (128, 128, 128),
    "grey": (128, 128, 128), "turquoise": (30, 190, 190), "teal": (0, 128, 128), "navy": (20, 35, 90), "silver": (192, 192, 200),
    "copper": (184, 115, 51), "lime": (150, 215, 30), "mustard": (225, 170, 20), "senf": (225, 170, 20), "senfgelb": (225, 170, 20),
    "creme": (250, 240, 215), "cream": (250, 240, 215), "khaki": (190, 180, 120), "koralle": (250, 110, 90), "coral": (250, 110, 90),
}
SHADES = (("hell", 0.18, 0.0), ("light", 0.18, 0.0), ("pastell", 0.28, -0.2), ("pastel", 0.28, -0.2), ("dunkel", -0.2, 0.0), ("dark", -0.2, 0.0),
          ("tief", -0.1, 0.1), ("deep", -0.1, 0.1), ("kräftig", 0.0, 0.2), ("leuchtend", 0.0, 0.2), ("knall", 0.0, 0.2), ("bright", 0.0, 0.2),
          ("vivid", 0.0, 0.2), ("satt", 0.0, 0.15))
HEX = re.compile(r"#([0-9a-f]{6}|[0-9a-f]{3})\b", re.I)
_WORD = "|".join(sorted((re.escape(name) for name in COLORS), key=len, reverse=True))
COLOR_WORD = re.compile(rf"\b((?:(?:hell|dunkel|tief|kräftig\w*|leuchtend\w*|knall\w*|satt\w*|pastell\w*|light|dark|deep|bright|vivid|pastel)[- ]?)?"
                        rf"(?:sonnen|zitronen|senf|himmel|marine|lind|oliv|limetten|karmin)?(?:{_WORD}))(?:e[nmrs]?)?\b", re.I)


NOT_TARGET = re.compile(r"(?:statt|anstatt|anstelle|instead of|rather than|nicht|not|weg von|from)\s+(?:(?:dem|der|des|den|die|das|einem|einer|einen|a|an|the)\s+)?$", re.I)


def _candidates(text):
    found = []
    if not isinstance(text, str):
        return found
    for match in HEX.finditer(text):
        digits = match[1] if len(match[1]) == 6 else "".join(ch * 2 for ch in match[1])
        found.append((match.start(), tuple(int(digits[i:i + 2], 16) for i in (0, 2, 4)), "#" + digits.lower()))
    for match in COLOR_WORD.finditer(text):
        rgb = _lookup(match[1].lower().replace(" ", "").replace("-", ""))
        if rgb:
            found.append((match.start(), rgb, match[1].strip()))
    return sorted(found)


def parse_color(text):
    """The colour a sentence wants, as ``(rgb, word)``, or ``(None, "")``.

    Reads ``#ffcc00``, ``#fc0``, German and English colour words and a shade word before them ("dunkelrot", "light blue"). A
    sentence often names the old colour as well ("den dunkelblauen Becher in einen gelben"): the wanted colour is the last one
    named, and one that follows "statt", "instead of" or "nicht" is never wanted."""
    wanted = [item for item in _candidates(text) if not NOT_TARGET.search(text[max(0, item[0] - 28):item[0]])]
    return (wanted[-1][1], wanted[-1][2]) if wanted else (None, "")


def parse_source_color(text):
    """The old colour of the thing to change, when the sentence names it ("den dunkelblauen Becher ..."), as ``(rgb, word)``."""
    candidates = _candidates(text)
    wanted = [item for item in candidates if not NOT_TARGET.search(text[max(0, item[0] - 28):item[0]])]
    if not wanted:
        return None, ""
    others = [item for item in candidates if item[0] != wanted[-1][0]]
    return (others[0][1], others[0][2]) if others else (None, "")


def _lookup(word):
    if word in COLORS:
        return COLORS[word]
    for name, shade_l, shade_s in SHADES:
        if word.startswith(name) and word[len(name):] in COLORS:
            r, g, b = (c / 255 for c in COLORS[word[len(name):]])
            h, l, s = colorsys.rgb_to_hls(r, g, b)
            l, s = min(0.92, max(0.08, l + shade_l)), min(1.0, max(0.0, s + shade_s))
            return tuple(round(c * 255) for c in colorsys.hls_to_rgb(h, l, s))
    return None


def hex_of(rgb):
    return "#%02x%02x%02x" % tuple(rgb)


def clean_hex(value):
    """A colour from the browser's colour input (``#rrggbb``) or None."""
    if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        return tuple(int(value[i:i + 2], 16) for i in (1, 3, 5))
    return None


# ---------------------------------------------------------------------------------------------------------------- colour spaces
_M = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]]) if np is not None else None
_WHITE = np.array([0.95047, 1.0, 1.08883]) if np is not None else None


def _to_lab(rgb):
    """sRGB (0..255, shape [..., 3]) -> CIE L*a*b* (D65)."""
    c = rgb / 255.0
    linear = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = (linear @ _M.T) / _WHITE
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def _from_lab(lab):
    """CIE L*a*b* -> linear sRGB (not yet clipped), shape [..., 3]."""
    fy = (lab[..., 0] + 16) / 116
    fx, fz = fy + lab[..., 1] / 500, fy - lab[..., 2] / 200
    f = np.stack([fx, fy, fz], axis=-1)
    xyz = np.where(f ** 3 > 216 / 24389, f ** 3, (116 * f - 16) / (24389 / 27)) * _WHITE
    return xyz @ np.linalg.inv(_M).T


def _encode(linear):
    c = np.clip(linear, 0.0, 1.0)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055) * 255.0


def _in_gamut(lab):
    linear = _from_lab(lab)
    return np.all((linear >= -0.002) & (linear <= 1.002), axis=-1)


# ---------------------------------------------------------------------------------------------------------------- masks
def read_mask(mask_png, size):
    """A drawn mask as a boolean array of ``size`` (width, height). White, opaque pixels mark the area; erased ones are black or transparent."""
    _need()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(mask_png)) as image:
                if image.format != "PNG" or image.width * image.height > MAX_PIXELS:
                    raise LocalEditError("mask_invalid")
                image.load()
                grey = ImageOps.exif_transpose(image).convert("RGBA")
    except LocalEditError:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise LocalEditError("mask_invalid")
    width, height = size
    if abs(grey.width / grey.height - width / height) / (width / height) > 0.015:
        raise LocalEditError("mask_size_mismatch")
    luminance = ImageChops.multiply(grey.convert("L"), grey.getchannel("A"))
    if luminance.size != (width, height):
        luminance = luminance.resize((width, height), Image.Resampling.BILINEAR)
    marked = np.asarray(luminance) >= 128
    if marked.sum() < max(16, width * height * 0.0005):
        raise LocalEditError("mask_empty", 400, "Markiere zuerst die Fläche, die sich ändern soll.")
    return marked


def read_mask_png(mask_png, size):
    """The drawn mask as a clean binary PNG (white = marked) at ``size``: the form in which the studio stores and re-reads masks."""
    marked = read_mask(mask_png, size)
    return _save((marked * 255).astype(np.uint8), "L")


def inward_alpha(marked, feather):
    """0..1 weights that are 1 deep inside the marked area, fall to 0 at its edge and are exactly 0 outside it.

    The transition lives entirely inside the area: a pixel that is not marked can never receive a weight."""
    if feather <= 0:
        return marked.astype(np.float32)
    blurred = Image.fromarray((marked * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(feather / 2))
    inner = np.clip((np.asarray(blurred, dtype=np.float32) / 255.0 - 0.5) * 2.0, 0.0, 1.0)
    return np.where(marked, np.maximum(inner, 0.0), 0.0).astype(np.float32)


def _open_rgb(png):
    with Image.open(io.BytesIO(png)) as image:
        image.load()
        return image.convert("RGB")


def _save(array_or_image, mode="RGB"):
    image = array_or_image if isinstance(array_or_image, Image.Image) else Image.fromarray(array_or_image, mode)
    out = io.BytesIO()
    image.save(out, format="PNG")
    return out.getvalue()


# ---------------------------------------------------------------------------------------------------------------- recolour
def _hue_features(lab):
    """Where a pixel sits in colour terms, for grouping: a* and b* plus a quarter of the lightness, so that a bright and a deeply shaded
    version of one colour become two groups (they are joined again by their hue in ``_object_gate``) and black and white do not merge."""
    return np.concatenate([lab[..., 1:], 0.25 * lab[..., :1]], axis=-1)


def _object_gate(lab, marked, hint_rgb=None):
    """Which marked pixels belong to the object whose colour changes. A rough brush stroke also touches the table or the wall:
    the marked pixels are split into colour groups (k-means on a*, b* and a little lightness), and the object is the group that
    is closest to the old colour the instruction names ("den dunkelblauen Becher"), else the largest group. Pixels get a soft
    weight, so reflections and shades that sit closer to the object than to the table stay with the object.

    A mask whose pixels do not fall into clearly different groups (an evenly coloured object, a precisely drawn mask) counts as
    one object: every marked pixel is recoloured. Returns ``(weights, info)``."""
    features = _hue_features(lab)
    points = features[marked]
    info = {"gated": False, "groups": 1, "hue_source": None}
    sample = points if len(points) <= 20000 else points[np.random.default_rng(7).choice(len(points), 20000, replace=False)]
    centres = [sample[int(np.argmax(np.linalg.norm(sample - sample.mean(axis=0), axis=1)))]]
    for _ in range(2):
        gap = np.min([np.linalg.norm(sample - c, axis=1) for c in centres], axis=0)
        centres.append(sample[int(np.argmax(gap))])
    centres = np.array(centres)
    for _ in range(12):
        owner = np.argmin(np.linalg.norm(sample[:, None, :] - centres[None, :, :], axis=2), axis=1)
        for index in range(len(centres)):
            if (owner == index).any():
                centres[index] = sample[owner == index].mean(axis=0)
    owner = np.argmin(np.linalg.norm(sample[:, None, :] - centres[None, :, :], axis=2), axis=1)
    sizes = np.array([(owner == index).sum() for index in range(len(centres))], dtype=float)
    keep = [index for index in range(len(centres)) if sizes[index] >= 0.04 * len(sample)]      # a group of a few stray pixels is noise
    merged = []
    for index in keep:
        for group in merged:
            if np.linalg.norm(centres[index] - centres[group[0]]) < 14:
                group.append(index)
                break
        else:
            merged.append([index])
    if len(merged) < 2:
        return marked.astype(np.float32), info
    groups = np.array([np.average(centres[group], axis=0, weights=sizes[group]) for group in merged])
    weight_of = [sizes[group].sum() for group in merged]
    chosen = int(np.argmax(weight_of))
    if hint_rgb is not None:
        chosen = int(np.argmin(np.linalg.norm(groups - _hue_features(_to_lab(np.array(hint_rgb, dtype=np.float64)[None, :]))[0], axis=1)))
        info["hue_source"] = "instruction"
    else:
        info["hue_source"] = "area"
    # The object may be split into several groups by its own shading (a bright and a dark red): join the groups that have its hue.
    angle = np.degrees(np.arctan2(groups[:, 1], groups[:, 0]))
    chroma_of = np.hypot(groups[:, 0], groups[:, 1])
    own = [index for index in range(len(groups)) if index == chosen or
           (chroma_of[index] >= max(16.0, 0.3 * chroma_of[chosen]) and abs((angle[index] - angle[chosen] + 180) % 360 - 180) < 18)]
    distance = np.linalg.norm(features[..., None, :] - groups[None, None, :, :], axis=-1)       # [h, w, groups]
    scaled = -(distance - distance.min(axis=-1, keepdims=True)) / 3.5
    soft = np.exp(scaled)
    soft = soft[..., own].sum(axis=-1) / soft.sum(axis=-1)
    # A pixel that is close to none of the groups (a colour that was too rare to form a group, such as a grey chair at the edge of the
    # stroke) is not the object: its weight fades with the distance to the nearest group, beyond the spread an object's own shading has.
    soft = soft * np.exp(-0.5 * (np.maximum(distance.min(axis=-1) - 10.0, 0.0) / 6.0) ** 2)
    weights = np.where(marked, soft, 0.0).astype(np.float32)
    # A colourless reflection or a deep shade that is enclosed by the object belongs to it, unless it clearly has another colour.
    chroma = np.hypot(lab[..., 1], lab[..., 2])
    enclosed = _enclosed(weights > 0.5, marked) & (chroma < 14)
    weights = np.where(enclosed, np.maximum(weights, 1.0), weights).astype(np.float32)
    info.update({"gated": True, "groups": len(groups)})
    return weights, info


def _enclosed(core, marked):
    """Marked pixels outside ``core`` that have core pixels on both sides in their row or in their column, at most a tenth of the
    object's size apart: a reflection or a shade that runs through the object. A wider gap (another object between two parts) stays open."""
    rows, cols = np.where(core)
    if rows.size == 0:
        return np.zeros(core.shape, dtype=bool)
    width = max(10, int(0.1 * max(rows.max() - rows.min(), cols.max() - cols.min())))

    def sandwiched(grid):                                   # along the last axis
        index = np.arange(grid.shape[1])[None, :]
        before = np.maximum.accumulate(np.where(grid, index, -10**6), axis=1)
        after = np.flip(np.minimum.accumulate(np.flip(np.where(grid, index, 10**6), axis=1), axis=1), axis=1)
        return (after - before <= width) & (before > -10**5) & (after < 10**5)

    return (sandwiched(core) | sandwiched(core.T).T) & marked & ~core


def recolor(original_png, mask_png, target_rgb, *, feather=3, from_rgb=None):
    """Move the colour of the marked pixels to ``target_rgb``; keep their brightness variation, edges and texture.

    ``from_rgb`` is the old colour the instruction names, if any; it tells which of several colours in a rough mask is meant.
    Returns ``(png, report)``. The output has the size of the original; unmarked pixels are copied from it unchanged."""
    _need()
    base = _open_rgb(original_png)
    size = base.size
    marked = read_mask(mask_png, size)
    pixels = np.asarray(base, dtype=np.uint8)
    rows, cols = np.where(marked)
    margin = 16                                                          # room for the feather and the closing; nothing outside is ever touched
    top, bottom = max(0, int(rows.min()) - margin), min(size[1], int(rows.max()) + 1 + margin)
    left, right = max(0, int(cols.min()) - margin), min(size[0], int(cols.max()) + 1 + margin)
    window = (slice(top, bottom), slice(left, right))
    full_pixels, pixels, full_marked, marked = pixels, pixels[window], marked, marked[window]
    lab = _to_lab(pixels.astype(np.float64))
    weights, gate = _object_gate(lab, marked, from_rgb)
    core = weights > 0.5
    if core.sum() < 16:
        raise LocalEditError("recolor_no_target", 422, "In der Markierung habe ich keine Fläche gefunden, deren Farbe sich ändern lässt.")
    target_lab = _to_lab(np.array(target_rgb, dtype=np.float64)[None, :])[0]
    target_l, target_chroma = float(target_lab[0]), float(math.hypot(target_lab[1], target_lab[2]))
    target_dir = (target_lab[1] / target_chroma, target_lab[2] / target_chroma) if target_chroma > 1e-6 else (0.0, 0.0)
    median_l = float(np.median(lab[..., 0][core]))
    old_l = np.clip(lab[..., 0], 0.0, 100.0)
    # Brightness: the object's own shading around its median is kept (as a ratio, softened when the jump is large).
    jump = abs(math.log(max(target_l, 3.0) / max(median_l, 3.0)))
    exponent = 1.0 - 0.6 * min(1.0, jump)
    body = target_l * (1.0 - 0.15 * min(1.0, jump)) if target_l > median_l else target_l   # a bright colour keeps head-room for its lights
    ratio = np.maximum(old_l, 0.5) / max(median_l, 3.0)
    new_l = max(body, 3.0) * np.power(ratio, exponent)
    over = new_l > 92.0                                                 # a soft shoulder instead of clipping the lights flat
    new_l = np.where(over, 92.0 + (new_l - 92.0) * 0.12, new_l)
    new_l = np.clip(new_l, 0.0, 98.0)
    # Chroma: the target's, faded only in the deepest shadows and the very brightest lights where real surfaces lose their colour.
    fade = np.clip(new_l / 14.0, 0.0, 1.0) * np.clip((100.0 - new_l) / 4.0, 0.3, 1.0)
    chroma = target_chroma * fade
    new_lab = np.stack([new_l, chroma * target_dir[0], chroma * target_dir[1]], axis=-1)
    # Pull the chroma back until the colour fits into sRGB (a very saturated yellow at mid brightness does not).
    low, high = np.zeros(new_l.shape), np.ones(new_l.shape)
    for _ in range(8):
        mid = (low + high) / 2
        probe = np.stack([new_l, new_lab[..., 1] * mid, new_lab[..., 2] * mid], axis=-1)
        fits = _in_gamut(probe)
        low, high = np.where(fits, mid, low), np.where(fits, high, mid)
    new_lab[..., 1] *= low
    new_lab[..., 2] *= low
    recolored = _encode(_from_lab(new_lab))
    alpha = (inward_alpha(marked, feather) * weights)[..., None]
    mixed = pixels.astype(np.float64) * (1 - alpha) + recolored * alpha
    patch = pixels.copy()
    touched = alpha[..., 0] > 0
    patch[touched] = np.clip(np.rint(mixed[touched]), 0, 255).astype(np.uint8)
    out = full_pixels.copy()
    out[window] = patch
    report = {"size": list(size), "marked": int(marked.sum()), "recolored": int((alpha[..., 0] > 0.5).sum()), "feather": int(feather),
              "target": hex_of(target_rgb), "source_lightness": round(median_l, 1), "target_lightness": round(target_l, 1), **gate}
    return _save(out), report


def verify_recolor(original_png, result_png, mask_png, target_rgb):
    """Measure a finished recolour from its two files. Returns a list of ``{id, state, text}``.

    ``content`` is the only check that looks at the wish itself: the mean hue of the changed pixels against the wanted hue."""
    _need()
    checks = []
    base, result = _open_rgb(original_png), _open_rgb(result_png)
    if base.size != result.size:
        return [{"id": "dimensions", "state": "fail", "text": f"Größe weicht ab: {result.width}×{result.height} statt {base.width}×{base.height}"}]
    checks.append({"id": "decode", "state": "ok", "text": f"Bilddatei lesbar ({result.width}×{result.height}, PNG)"})
    checks.append({"id": "dimensions", "state": "ok", "text": f"Auflösung und Seitenverhältnis wie das Original ({base.width}×{base.height})"})
    marked = read_mask(mask_png, base.size)
    before, after = np.asarray(base, dtype=np.int16), np.asarray(result, dtype=np.int16)
    differs = np.any(before != after, axis=-1)
    stray = int((differs & ~marked).sum())
    outside = int((~marked).sum())
    checks.append({"id": "outside_mask", "state": "ok" if stray == 0 else "fail",
                   "text": (f"Außerhalb der Markierung Pixel für Pixel unverändert (0 von {outside:,} Pixeln weichen ab)".replace(",", ".") if stray == 0
                            else f"Außerhalb der Markierung weichen {stray:,} Pixel ab".replace(",", "."))})
    changed = differs & marked
    share = float(changed.sum()) / max(1, int(marked.sum()))
    checks.append({"id": "inside_mask", "state": "ok" if share >= 0.15 else "warn",
                   "text": f"In der Markierung wurden {share * 100:.0f} % der Pixel verändert (Rest: andere Farben oder Lichter, die bewusst bleiben)"
                   if share >= 0.15 else "In der Markierung wurde kaum etwas umgefärbt. Die markierte Fläche enthält vermutlich nicht die Farbe, die sich ändern sollte."})
    checks.append({"id": "mode", "state": "ok", "text": "Lokale Farbkorrektur ausgeführt (kein Bildmodell, keine GPU)"})
    if changed.sum() >= 16:
        lab = _to_lab(np.asarray(result, dtype=np.float64)[changed])
        target = _to_lab(np.array(target_rgb, dtype=np.float64)[None, :])[0]
        chroma = np.hypot(lab[:, 1], lab[:, 2])
        usable = chroma > 8
        if usable.sum() >= 16 and math.hypot(target[1], target[2]) > 12:
            mean = (lab[usable, 1:] / chroma[usable][:, None]).mean(axis=0)
            angle = math.degrees(math.acos(max(-1.0, min(1.0, (mean[0] * target[1] + mean[1] * target[2]) / (math.hypot(*mean) * math.hypot(target[1], target[2]))))))
            good = angle <= 25
            checks.append({"id": "content", "state": "ok" if good else "warn",
                           "text": f"Inhalt gemessen: Der Farbton der umgefärbten Pixel weicht um {angle:.0f}° vom gewünschten Farbton ab"
                           + (" (Wunschfarbe erreicht)" if good else ". Die Farbe stimmt nicht überzeugend, prüfe das Bild und wähle gegebenenfalls eine andere Farbe.")})
        else:
            checks.append({"id": "content", "state": "info", "text": "Die Wunschfarbe ist (fast) unbunt; ein Farbton lässt sich nicht messen. Bitte prüfe das Ergebnis."})
    else:
        checks.append({"id": "content", "state": "warn", "text": "Es wurden zu wenige Pixel verändert, um die Farbe zu messen."})
    return checks


# ---------------------------------------------------------------------------------------------------------------- cutout
def cutout(original_png, mask_png, *, feather=2):
    """Keep the marked subject and make everything else transparent. Returns ``(rgba png, report)``.

    The colour of every kept pixel is the original's; only the alpha channel changes."""
    _need()
    base = _open_rgb(original_png)
    marked = read_mask(mask_png, base.size)
    alpha = np.rint(inward_alpha(marked, feather) * 255).astype(np.uint8)
    rgba = np.dstack([np.asarray(base, dtype=np.uint8), alpha])
    return _save(rgba, "RGBA"), {"size": list(base.size), "kept": int(marked.sum()), "feather": int(feather)}


def verify_cutout(original_png, result_png, mask_png):
    _need()
    base = _open_rgb(original_png)
    with Image.open(io.BytesIO(result_png)) as opened:
        opened.load()
        rgba = opened.convert("RGBA")
        has_alpha = opened.mode == "RGBA"
    checks = [{"id": "decode", "state": "ok", "text": f"Bilddatei lesbar ({rgba.width}×{rgba.height}, PNG mit Alpha-Kanal)" if has_alpha else "Bilddatei lesbar"}]
    if rgba.size != base.size or not has_alpha:
        return [{"id": "dimensions", "state": "fail", "text": "Das Ergebnis hat nicht die Größe des Originals oder keinen Alpha-Kanal."}]
    checks.append({"id": "dimensions", "state": "ok", "text": f"Auflösung und Seitenverhältnis wie das Original ({base.width}×{base.height})"})
    marked = read_mask(mask_png, base.size)
    data = np.asarray(rgba)
    leaked = int(((data[..., 3] > 0) & ~marked).sum())
    checks.append({"id": "outside_mask", "state": "ok" if leaked == 0 else "fail",
                   "text": "Außerhalb der Markierung ist alles vollständig transparent" if leaked == 0 else f"{leaked:,} Pixel außerhalb der Markierung sind nicht transparent".replace(",", ".")})
    colour_same = bool(np.array_equal(data[..., :3][data[..., 3] > 0], np.asarray(base)[data[..., 3] > 0]))
    checks.append({"id": "colour", "state": "ok" if colour_same else "fail",
                   "text": "Die Farben der behaltenen Pixel sind unverändert" if colour_same else "Die Farben der behaltenen Pixel wurden verändert"})
    checks.append({"id": "mode", "state": "ok", "text": "Lokale Freistellung ausgeführt (kein Bildmodell, keine GPU)"})
    return checks


# ---------------------------------------------------------------------------------------------------------------- transforms
def transform(original_png, op, mask_png=None):
    """Rotate, mirror, resize or crop. ``op`` is ``{"kind": "rotate", "degrees": 90|180|270}``, ``{"kind": "flip", "axis": "horizontal"|"vertical"}``,
    ``{"kind": "resize", "width": w, "height": h}`` or ``{"kind": "crop", "aspect": [w, h]}`` / ``{"kind": "crop", "box": true}`` (crop to the mask).

    Returns ``(png, report)``. Rotating by multiples of 90 and mirroring only move pixels."""
    _need()
    base = _open_rgb(original_png)
    kind = op.get("kind")
    if kind == "rotate":
        degrees = op.get("degrees")
        if degrees not in (90, 180, 270):
            raise LocalEditError("transform_unclear", 422, "Ich drehe in Schritten von 90, 180 oder 270 Grad.")
        result = base.rotate(-degrees, expand=True) if degrees != 180 else base.rotate(180)
        # Image.rotate turns counter-clockwise; ``degrees`` is clockwise.
    elif kind == "flip":
        result = ImageOps.flip(base) if op.get("axis") == "vertical" else ImageOps.mirror(base)
    elif kind == "resize":
        width, height = int(op["width"]), int(op["height"])
        if not (16 <= width <= 8192 and 16 <= height <= 8192 and width * height <= MAX_PIXELS):
            raise LocalEditError("transform_size_invalid", 422, "Diese Größe ist nicht möglich (16 bis 8192 Pixel je Seite, höchstens 16 Megapixel).")
        result = base.resize((width, height), Image.Resampling.LANCZOS)
    elif kind == "crop":
        if op.get("box"):
            marked = read_mask(mask_png, base.size)
            rows, cols = np.where(marked)
            box = (int(cols.min()), int(rows.min()), int(cols.max()) + 1, int(rows.max()) + 1)
        else:
            aw, ah = op["aspect"]
            if base.width * ah > base.height * aw:                       # too wide: cut the sides
                width = round(base.height * aw / ah)
                left = (base.width - width) // 2
                box = (left, 0, left + width, base.height)
            else:
                height = round(base.width * ah / aw)
                top = (base.height - height) // 2
                box = (0, top, base.width, top + height)
        if box[2] - box[0] < 16 or box[3] - box[1] < 16:
            raise LocalEditError("transform_size_invalid", 422, "Der Ausschnitt wäre zu klein.")
        result = base.crop(box)
    else:
        raise LocalEditError("transform_unclear", 422)
    return _save(result), {"size": list(result.size), "from": list(base.size), "kind": kind}


def verify_transform(original_png, result_png, op):
    _need()
    base, result = _open_rgb(original_png), _open_rgb(result_png)
    checks = [{"id": "decode", "state": "ok", "text": f"Bilddatei lesbar ({result.width}×{result.height}, PNG)"}]
    kind = op.get("kind")
    if kind in ("rotate", "flip"):
        expect = (base.height, base.width) if op.get("degrees") in (90, 270) else base.size
        pixels_kept = sorted(map(int, np.asarray(base).reshape(-1, 3).sum(axis=0))) == sorted(map(int, np.asarray(result).reshape(-1, 3).sum(axis=0)))
        checks.append({"id": "dimensions", "state": "ok" if result.size == expect else "fail",
                       "text": f"Größe {result.width}×{result.height}" if result.size == expect else f"Größe weicht ab: {result.width}×{result.height} statt {expect[0]}×{expect[1]}"})
        checks.append({"id": "pixels", "state": "ok" if pixels_kept else "fail",
                       "text": "Alle Pixel sind erhalten, sie wurden nur verschoben (Farbsummen identisch)" if pixels_kept else "Die Pixelwerte stimmen nicht mit dem Original überein"})
    elif kind == "resize":
        want = (op["width"], op["height"])
        checks.append({"id": "dimensions", "state": "ok" if result.size == want else "fail", "text": f"Größe {result.width}×{result.height}"})
    else:
        checks.append({"id": "dimensions", "state": "ok", "text": f"Ausschnitt {result.width}×{result.height} aus {base.width}×{base.height}"})
    checks.append({"id": "mode", "state": "ok", "text": "Lokale Bildverarbeitung ausgeführt (kein Bildmodell, keine GPU)"})
    return checks


# ---------------------------------------------------------------------------------------------------------------- generative inpaint, composed with the original
def compose_inpaint(original_png, result_png, mask_png, fit, *, feather=8):
    """Put an inpainted result back into the ORIGINAL picture, at the original's resolution.

    The service redraws a working copy that is smaller than the original and may be cropped. Here the result is scaled to
    the original, then composed through the drawn mask with an inward feather: outside the mask every pixel is the original's.
    Returns ``(png, report)``."""
    _need()
    base = _open_rgb(original_png)
    result = _open_rgb(result_png)
    marked = read_mask(mask_png, base.size)
    crop = (fit or {}).get("crop")
    box = tuple(crop["box"]) if crop else (0, 0, base.width, base.height)
    region = result.resize((box[2] - box[0], box[3] - box[1]), Image.Resampling.LANCZOS)
    layer = np.asarray(base, dtype=np.float64).copy()
    scaled = np.asarray(region, dtype=np.float64)
    inside = np.zeros(marked.shape, dtype=bool)
    inside[box[1]:box[3], box[0]:box[2]] = True
    usable = marked & inside                                             # marked pixels outside the crop have no generated content
    weights = inward_alpha(usable, feather)[..., None]
    patch = layer.copy()
    patch[box[1]:box[3], box[0]:box[2]] = scaled
    mixed = layer * (1 - weights) + patch * weights
    out = np.asarray(base, dtype=np.uint8).copy()
    touched = weights[..., 0] > 0
    out[touched] = np.clip(np.rint(mixed[touched]), 0, 255).astype(np.uint8)
    return _save(out), {"size": list(base.size), "marked": int(marked.sum()), "composed": int(touched.sum()), "feather": int(feather),
                        "outside_crop": int((marked & ~inside).sum())}


def verify_composed(original_png, result_png, mask_png):
    """Outside the mask the composed result must equal the original exactly; inside it must differ somewhere."""
    _need()
    base, result = _open_rgb(original_png), _open_rgb(result_png)
    if base.size != result.size:
        return [{"id": "dimensions", "state": "fail", "text": f"Größe weicht ab: {result.width}×{result.height} statt {base.width}×{base.height}"}]
    marked = read_mask(mask_png, base.size)
    differs = np.any(np.asarray(base, dtype=np.int16) != np.asarray(result, dtype=np.int16), axis=-1)
    stray = int((differs & ~marked).sum())
    outside = int((~marked).sum())
    checks = [{"id": "composed", "state": "ok" if stray == 0 else "fail",
               "text": (f"Mit dem Original zusammengesetzt: außerhalb der Markierung Pixel für Pixel unverändert (0 von {outside:,} Pixeln weichen ab, "
                        f"{base.width}×{base.height})".replace(",", ".") if stray == 0
                        else f"Außerhalb der Markierung weichen {stray:,} Pixel vom Original ab".replace(",", "."))}]
    share = float((differs & marked).sum()) / max(1, int(marked.sum()))
    checks.append({"id": "inside_mask", "state": "ok" if share >= 0.05 else "warn",
                   "text": f"In der Markierung wurden {share * 100:.0f} % der Pixel verändert" if share >= 0.05
                   else "In der markierten Fläche hat sich kaum etwas verändert. Eine höhere Stärke oder ein anderer Seed kann helfen."})
    return checks
