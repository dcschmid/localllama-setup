#!/usr/bin/env python3
"""Editing pictures in the chat: uploads, the version tree, honest capability checks, jobs against the atelier contract.

Unit tests check the pure module ``libexec/creative_studio_imageedit.py``. Integration tests start the real studio server
(``libexec/llama-creative-studio``) on a temporary database behind ``tests/creative_studio_atelier_fake.py``, a stand-in
that follows the image service's real Studio API (uploads, verified editing modes, mask rules, Idempotency-Key). The GPU check
follows a file, so "GPU busy" can be tested. No real model, GPU or live data is touched.

    python3 tests/creative-studio-imageedit.py                     # all tests
    python3 tests/creative-studio-imageedit.py --serve-fixture 18740   # a studio + fake atelier for the browser tests
"""
import base64
import hashlib
import io
import json
import os
import runpy
import socket
import stat
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "libexec"))
sys.path.insert(0, str(ROOT / "tests"))
import creative_studio_imageedit as ie                       # noqa: E402
from creative_studio_atelier_fake import FakeAtelier, default_models     # noqa: E402


# ------------------------------------------------------------------------------------------------------------------ pictures
def scene(width=1600, height=1200):
    """A picture with a red box on the left and a blue disc on the right, so positions can be told apart."""
    image = Image.new("RGB", (width, height), (200, 210, 220))
    draw = ImageDraw.Draw(image)
    draw.rectangle((width * .15, height * .25, width * .5, height * .7), fill=(180, 60, 60))
    draw.ellipse((width * .6, height * .3, width * .9, height * .7), fill=(60, 120, 200))
    return image


def encode(image, fmt, **options):
    out = io.BytesIO()
    image.save(out, format=fmt, **options)
    return out.getvalue()


def png(width=1600, height=1200):
    return encode(scene(width, height), "PNG")


def jpeg_with_exif(orientation=6, width=1200, height=800):
    exif = Image.Exif()
    exif[0x0112] = orientation
    exif[0x010F] = "SecretCamera"
    gps = exif.get_ifd(0x8825)
    gps[1], gps[2], gps[3], gps[4] = "N", (52.0, 31.0, 12.0), "E", (13.0, 24.0, 18.0)
    return encode(scene(width, height), "JPEG", exif=exif)


def b64(raw):
    return base64.b64encode(raw).decode()


def mask_png(width, height, boxes):
    """A mask like the browser draws it: black, with white areas (boxes are fractions of the picture)."""
    mask = Image.new("RGB", (width, height), (0, 0, 0))
    draw = ImageDraw.Draw(mask)
    for left, top, right, bottom in boxes:
        draw.rectangle((left * width, top * height, right * width, bottom * height), fill=(255, 255, 255))
    return encode(mask, "PNG")


CATALOG = {"models": default_models(), "presets": [{"id": "anime", "name": "Anime", "suffix": "anime illustration", "negative": "photorealistic", "tip": ""}],
           "recipes": [{"id": "anima-film", "model": "anima", "style": "anime film still"}]}


def catalog(**changes):
    models = default_models()
    for item in models:
        item.update(changes.get(item["id"], {}))
    return {**CATALOG, "models": models}


# ------------------------------------------------------------------------------------------------------------------ unit tests
class UploadValidation(unittest.TestCase):
    def test_png_jpeg_and_webp_become_one_private_png_without_metadata(self):
        for name, raw in (("png", png(800, 600)), ("jpeg", encode(scene(800, 600), "JPEG")), ("webp", encode(scene(800, 600), "WEBP"))):
            clean, width, height, alpha = ie.canonical(raw)
            self.assertEqual((width, height, alpha), (800, 600, False), name)
            with Image.open(io.BytesIO(clean)) as opened:
                self.assertEqual((opened.format, opened.mode), ("PNG", "RGB"), name)

    def test_exif_orientation_is_applied_and_location_data_is_removed(self):
        raw = jpeg_with_exif(orientation=6, width=1200, height=800)
        self.assertIn(b"SecretCamera", raw)
        clean, width, height, _ = ie.canonical(raw)
        self.assertEqual((width, height), (800, 1200))            # rotated by the orientation tag
        self.assertNotIn(b"SecretCamera", clean)
        with Image.open(io.BytesIO(clean)) as opened:
            self.assertEqual(len(opened.getexif()), 0)
            self.assertEqual(opened.info.get("exif"), None)

    def test_the_content_decides_not_the_name_or_a_declared_type(self):
        for code, raw in (("image_type_unsupported", encode(scene(200, 200), "GIF")),
                          ("image_type_unsupported", encode(scene(200, 200), "BMP")),
                          ("image_invalid", b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
                          ("image_invalid", b"<html>not an image</html>"),
                          ("image_invalid", png(300, 300)[:200]),                        # truncated
                          ("image_invalid", b"\x89PNG\r\n\x1a\n" + b"\x00" * 64),
                          ("image_empty", b"")):
            with self.assertRaises(ie.ImageEditError) as caught:
                ie.canonical(raw)
            self.assertEqual(str(caught.exception), code)

    def test_limits_size_pixels_animation_and_tiny_pictures(self):
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.canonical(b"x" * (ie.MAX_BYTES + 1))
        self.assertEqual((str(caught.exception), caught.exception.status), ("image_too_large", 413))
        bomb = encode(Image.new("L", (6000, 6000), 0), "PNG")                              # 36 megapixels, a few KB
        self.assertLess(len(bomb), 200_000)
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.canonical(bomb)
        self.assertEqual(str(caught.exception), "image_dimensions_too_large")
        frames = [scene(100, 100), scene(100, 100).rotate(90)]
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.canonical(encode(frames[0], "WEBP", save_all=True, append_images=frames[1:]))
        self.assertEqual(str(caught.exception), "image_animated")
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.canonical(png(32, 32))
        self.assertEqual(str(caught.exception), "image_too_small")

    def test_transparency_is_placed_on_white_and_reported(self):
        rgba = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        ImageDraw.Draw(rgba).rectangle((50, 50, 150, 150), fill=(255, 0, 0, 255))
        clean, _, _, alpha = ie.canonical(encode(rgba, "PNG"))
        self.assertTrue(alpha)
        with Image.open(io.BytesIO(clean)) as opened:
            self.assertEqual(opened.getpixel((5, 5)), (255, 255, 255))
            self.assertEqual(opened.getpixel((100, 100)), (255, 0, 0))

    def test_a_file_name_is_only_a_label(self):
        for hostile in ("../../etc/passwd.png", "..\\..\\windows\\system32", "a\x00b.png", "x" * 500):
            label = ie.clean_name(hostile)
            self.assertTrue(label and not any(c in label for c in "/\\\x00"), hostile)
            self.assertLessEqual(len(label), 80)
        self.assertIsNone(ie.clean_name(None))
        self.assertIsNone(ie.clean_name("\x00\x01"))


class FitAndMask(unittest.TestCase):
    def sizes(self, model="anima"):
        return ie.allowed_sizes(next(m for m in default_models() if m["id"] == model))

    def test_the_aspect_ratio_is_kept(self):
        for (w, h), expected in (((1600, 1200), "1024x768"), ((1920, 1080), "1024x576"), ((1200, 1600), "768x1024"), ((1000, 1000), "1024x1024"),
                                 ((3000, 2000), "960x640")):
            plan = ie.fit(w, h, self.sizes())
            self.assertEqual(plan["size"], expected, (w, h))
            self.assertIsNone(plan["crop"])
            self.assertLessEqual(plan["stretch_percent"], 2.0)

    def test_an_aspect_that_cannot_be_matched_is_cropped_and_says_how_much(self):
        plan = ie.fit(3000, 1000, [(1024, 576), (1024, 768), (1024, 1024)])
        self.assertIsNotNone(plan["crop"])
        left, top, right, bottom = plan["crop"]["box"]
        self.assertEqual((top, bottom), (0, 1000))
        self.assertAlmostEqual((right - left) / (bottom - top), 1024 / 576, delta=0.01)
        self.assertGreater(plan["crop"]["percent"], 40)
        self.assertEqual(left, 3000 - right)                                                   # centred

    def test_a_small_picture_is_not_blown_up_beyond_a_useful_size(self):
        plan = ie.fit(300, 200, self.sizes())
        self.assertLessEqual(plan["width"] * plan["height"], 400_000)
        self.assertGreater(plan["scale"], 1)

    def test_larger_sizes_need_a_verification_receipt(self):
        moss = next(m for m in default_models() if m["id"] == "moss")
        self.assertIn((1152, 768), ie.allowed_sizes(moss))
        self.assertNotIn((1152, 768), self.sizes("anima"))
        self.assertTrue(all(w * h <= ie.MAX_AREA for w, h in ie.allowed_sizes(moss)))

    def test_the_mask_lands_on_the_same_picture_content(self):
        """A marker drawn on the whole original ends up on the same relative spot of the working picture, also after a crop."""
        for (width, height, drawn) in ((1600, 1200, (800, 600)), (3000, 1000, (1500, 500)), (1000, 1600, (500, 800)), (1200, 1200, (300, 300))):
            sizes = [(1024, 576), (1024, 768), (768, 1024), (1024, 1024), (1024, 640)]
            plan = ie.fit(width, height, sizes)
            box = (0.60, 0.20, 0.70, 0.40)                                               # fractions of the ORIGINAL picture
            mask, share = ie.working_mask(mask_png(*drawn, [box]), (width, height), plan)
            with Image.open(io.BytesIO(mask)) as opened:
                self.assertEqual(opened.size, (plan["width"], plan["height"]))
                self.assertEqual(opened.mode, "L")
                self.assertEqual(sorted(set(opened.getdata())), [0, 255])               # binary
                found = opened.getbbox()
            crop = plan["crop"]["box"] if plan["crop"] else [0, 0, width, height]
            cw, ch = crop[2] - crop[0], crop[3] - crop[1]
            expected = [(box[0] * width - crop[0]) / cw * plan["width"], (box[1] * height - crop[1]) / ch * plan["height"],
                        (box[2] * width - crop[0]) / cw * plan["width"], (box[3] * height - crop[1]) / ch * plan["height"]]
            slack = max(plan["width"] / drawn[0], plan["height"] / drawn[1]) + 1.5          # one pixel of the drawn mask, scaled
            for got, want in zip(found, expected):
                self.assertAlmostEqual(got, want, delta=slack, msg=f"{width}x{height} {found} vs {expected}")

    def test_a_mask_outside_the_crop_is_empty_and_a_wrong_aspect_is_refused(self):
        plan = ie.fit(3000, 1000, [(1024, 576)])
        with self.assertRaises(ie.ImageEditError) as caught:                              # only in the part that the crop removed
            ie.working_mask(mask_png(3000, 1000, [(0.0, 0.0, 0.05, 1.0)]), (3000, 1000), plan)
        self.assertEqual(str(caught.exception), "mask_empty")
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.working_mask(mask_png(1000, 1000, [(0.2, 0.2, 0.4, 0.4)]), (1600, 1200), ie.fit(1600, 1200, [(1024, 768)]))
        self.assertEqual(str(caught.exception), "mask_size_mismatch")
        with self.assertRaises(ie.ImageEditError) as caught:
            ie.working_mask(mask_png(800, 600, []), (1600, 1200), ie.fit(1600, 1200, [(1024, 768)]))
        self.assertEqual(str(caught.exception), "mask_empty")
        with self.assertRaises(ie.ImageEditError):
            ie.working_mask(b"not a png", (1600, 1200), ie.fit(1600, 1200, [(1024, 768)]))

    def test_the_working_copy_has_exactly_the_job_size_and_leaves_the_original_alone(self):
        original = png(1600, 1200)
        before = hashlib.sha256(original).hexdigest()
        plan = ie.fit(1600, 1200, self.sizes())
        work = ie.working_image(original, plan)
        with Image.open(io.BytesIO(work)) as opened:
            self.assertEqual(opened.size, (1024, 768))
        self.assertEqual(hashlib.sha256(original).hexdigest(), before)


class Reading(unittest.TestCase):
    def read(self, text):
        info = ie.classify(text)
        return info["kind"], info["operation"], info["scope"]

    def test_the_examples_of_the_commission(self):
        for text, expected in (
            ("Entferne den Transporter im Hintergrund. Die Personen sollen unverändert bleiben.", ("edit", "remove", "local")),
            ("Mach den Hintergrund transparent.", ("edit", "cutout", "local")),
            ("Verwandle dieses Bild in eine Anime-Illustration.", ("edit", "style", "global")),
            ("Ändere nur die Farben, die Figuren bleiben erhalten.", ("edit", "lighting", "variation")),
            ("Entferne die Person rechts.", ("edit", "remove", "local")),
            ("Ersetze das Haus im Hintergrund durch ein anderes.", ("edit", "replace", "local")),
            ("Mach das Bild im Low-Poly-Stil.", ("edit", "style", "global")),
            ("Erstelle eine zweite Variante mit wärmeren Farben.", ("edit", "lighting", "variation")),
            ("Korrigiere die fehlerhaften Hände.", ("edit", "fix", "local")),
            ("Ändere nur die Beleuchtung zu Sonnenuntergang.", ("edit", "lighting", "variation")),
            ("Remove the van in the background.", ("edit", "remove", "local")),
            ("Turn this into a watercolor painting.", ("edit", "style", "global")),
            ("Make the background transparent", ("edit", "cutout", "local")),
        ):
            self.assertEqual(self.read(text), expected, text)

    def test_a_question_about_the_picture_is_not_an_edit(self):
        for text in ("Was ist auf dem Bild zu sehen?", "Beschreibe das Bild.", "What is in this image?", "Wie viele Personen sind zu sehen?"):
            self.assertEqual(self.read(text)[0], "describe", text)
        self.assertEqual(self.read("Kannst du den Himmel heller machen?")[0], "edit")

    def test_the_object_and_the_replacement_are_taken_from_the_words(self):
        info = ie.classify("Entferne den Transporter im Hintergrund.")
        self.assertEqual(info["object"], "Transporter")
        info = ie.classify("Ersetze das Haus im Hintergrund durch eine Windmühle.")
        self.assertEqual((info["object"], info["replacement"]), ("Haus", "eine Windmühle"))
        self.assertEqual(ie.classify("Verwandle das Bild in eine Anime-Illustration")["target"], "Anime-Illustration")


class Planning(unittest.TestCase):
    source = {"width": 1600, "height": 1200, "model": None}

    def plan(self, text, cat=None, **options):
        return ie.plan(text, catalog=cat or catalog(), source=self.source, **options)

    def test_without_a_preset_no_style_is_added(self):
        plan = self.plan("Ändere nur die Beleuchtung zu Sonnenuntergang.")
        self.assertIsNone(plan["preset"])
        self.assertEqual(plan["mode"], "img2img")
        request = ie.atelier_request(plan, seed=7)
        self.assertEqual(request["preset"], "none")
        self.assertNotIn("anime", request["prompt"].lower())
        self.assertNotIn("negative_prompt", request)
        self.assertEqual(plan["model"], "moss")                                 # the model that is already loaded

    def test_a_chosen_preset_is_added_and_a_profile_brings_its_model(self):
        plan = self.plan("Mach das schöner.", preset={"kind": "atelier", "id": "anime"})
        request = ie.atelier_request(plan, seed=1)
        self.assertEqual(request["preset"], "anime")
        self.assertIn("anime illustration", request["prompt"])
        self.assertEqual(request["negative_prompt"], "photorealistic")
        plan = self.plan("Mach das schöner.", preset={"kind": "profile", "id": "anima-aesthetic"})
        self.assertEqual(plan["model"], "anima")
        self.assertIn("anime film still", plan["prompt"])
        self.assertEqual(ie.atelier_request(plan, seed=1)["preset"], "none")       # a profile is not a service preset

    def test_a_preset_is_not_claimed_to_edit_when_its_model_cannot(self):
        cat = catalog(anima={"verified_modes": ["text"]})
        with self.assertRaises(ie.ImageEditError) as caught:
            self.plan("Mach das schöner.", cat, preset={"kind": "profile", "id": "anima-aesthetic"})
        self.assertEqual(str(caught.exception), "preset_model_unverified")
        self.assertEqual(caught.exception.status, 409)
        listed = {p["id"]: p for p in ie.catalog_presets(cat) if p["kind"] == "profile"}
        self.assertFalse(listed["anima-aesthetic"]["available"])
        self.assertIn("img2img", ie.catalog_presets(catalog())[0]["verified_modes"])
        with self.assertRaises(ie.ImageEditError) as caught:
            self.plan("x", preset={"kind": "atelier", "id": "does-not-exist"})
        self.assertEqual(caught.exception.status, 404)

    def test_an_unverified_or_missing_mode_is_never_used(self):
        with self.assertRaises(ie.ImageEditError) as caught:
            self.plan("Verwandle es in Pixel-Art.", catalog(**{m["id"]: {"verified_modes": ["text"]} for m in default_models()}))
        self.assertEqual(str(caught.exception), "no_verified_model")
        plan = self.plan("Verwandle es in Pixel-Art.", catalog(**{"flux-pixel": {"verified_modes": ["text"]}}))
        self.assertNotEqual(plan["model"], "flux-pixel")                            # the look is named, but that model is not verified
        with self.assertRaises(ie.ImageEditError) as caught:
            self.plan("Mach es heller.", overrides={"model": "z-image-turbo"}, cat=catalog(**{"z-image-turbo": {"installed": False}}))
        self.assertEqual(str(caught.exception), "model_mode_unverified")

    def test_inpaint_needs_its_own_verification(self):
        cat = catalog(**{"moss": {"verified_modes": ["text", "img2img"]}, "anima": {"verified_modes": ["text", "img2img"]}})
        plan = self.plan("Entferne die Person rechts.", cat, mask_share=0.1)
        self.assertEqual((plan["mode"], plan["model"]), ("inpaint", "z-image"))
        cat = catalog(**{m["id"]: {"verified_modes": ["text", "img2img"]} for m in default_models()})
        with self.assertRaises(ie.ImageEditError) as caught:
            self.plan("Entferne die Person rechts.", cat, mask_share=0.1)
        self.assertEqual(str(caught.exception), "no_verified_model")
        self.assertIn("inpaint", caught.exception.detail)

    def test_a_local_edit_without_a_mask_asks_for_one_and_never_pretends(self):
        self.assertEqual(self.plan("Entferne den Transporter im Hintergrund.")["needs"], "mask")
        forced = self.plan("Entferne den Transporter im Hintergrund.", scope="global")
        self.assertEqual(forced["mode"], "img2img")
        self.assertIn("local_without_mask", forced["notes"])
        self.assertTrue(forced["local_requested"])
        marked = self.plan("Entferne den Transporter im Hintergrund.", mask_share=0.05)
        self.assertEqual(marked["mode"], "inpaint")
        self.assertEqual(marked["negative_prompt"], "Transporter")
        self.assertIn("out-of-focus background that continues the surrounding scene", marked["prompt"])
        wanted = self.plan("Entferne das Fahrrad, dort soll nur eine leere Straße sein.", mask_share=0.05)
        self.assertTrue(wanted["prompt"].startswith("nur eine leere Straße sein"), wanted["prompt"])
        self.assertNotIn("..", self.plan("Ändere nur die Farben.", mask_share=None)["prompt"])
        self.assertGreaterEqual(marked["strength"], 0.9)

    def test_a_strength_is_sent_only_when_the_model_has_one(self):
        self.assertIn("strength", ie.atelier_request(self.plan("Mach es dramatischer."), seed=1))
        cat = catalog(moss={"edit": {}})
        plan = self.plan("Mach es dramatischer.", cat)
        self.assertIsNone(plan["strength"])
        self.assertNotIn("strength", ie.atelier_request(plan, seed=1))
        self.assertNotIn("strength", ie.atelier_request(self.plan("Mach es dramatischer.", cat, overrides={"strength": 0.4}), seed=1))
        self.assertEqual(ie.atelier_request(self.plan("Mach es dramatischer.", overrides={"strength": 0.4}), seed=1)["strength"], 0.4)

    def test_variations_keep_more_of_the_picture_than_restyles(self):
        restyle = self.plan("Verwandle das Bild in eine Anime-Illustration.", overrides={"model": "z-image"})["strength"]
        recolor = self.plan("Ändere nur die Farben, die Figuren bleiben erhalten.", overrides={"model": "z-image"})["strength"]
        self.assertLess(recolor, restyle)
        self.assertEqual(restyle, 0.7)

    def test_negative_prompts_only_for_models_that_take_them(self):
        plan = self.plan("Entferne den Transporter.", mask_share=0.1, overrides={"model": "z-image-turbo"})
        self.assertEqual(plan["negative_prompt"], "")
        self.assertNotIn("negative_prompt", ie.atelier_request(plan, seed=1))

    def test_the_size_keeps_the_aspect_ratio_and_says_when_it_crops(self):
        plan = self.plan("Mach es heller.")
        self.assertEqual((plan["size"], plan["fit"]["crop"]), ("1024x768", None))
        wide = ie.plan("Mach es heller.", catalog=catalog(), source={"width": 4000, "height": 800, "model": None})
        self.assertIn("cropped", wide["notes"])
        self.assertIsNotNone(wide["fit"]["crop"])

    def test_refusals_for_what_no_local_model_can_do(self):
        self.assertEqual(self.plan("Was ist auf dem Bild?")["refused"], "description_unavailable")

    def test_the_model_that_made_the_picture_is_kept_for_a_variation(self):
        plan = ie.plan("Ändere die Farben.", catalog=catalog(), source={**self.source, "model": "z-image"})
        self.assertEqual(plan["model"], "z-image")
        plan = ie.plan("Verwandle es in eine Anime-Illustration.", catalog=catalog(), source={**self.source, "model": "z-image"})
        self.assertEqual(plan["model"], "anima")                                    # the named look wins over the source model

    def test_hands_are_corrected_without_an_anatomy_claim(self):
        plan = self.plan("Korrigiere die fehlerhaften Hände.", mask_share=0.08)
        self.assertIn("anatomy_unchecked", plan["notes"])


class Measuring(unittest.TestCase):
    def setUp(self):
        self.source = encode(scene(1024, 768), "PNG")
        self.plan = {"fit": {"width": 1024, "height": 768}, "mode": "img2img", "scope": "global", "feather": 8}

    def states(self, result, plan=None, mask=None):
        return {c["id"]: c["state"] for c in ie.measure(result, self.source, plan or self.plan, mask)}

    def test_a_good_result_passes_and_an_unchanged_one_is_flagged(self):
        changed = encode(Image.eval(scene(1024, 768), lambda v: 255 - v), "PNG")
        states = self.states(changed)
        self.assertEqual((states["decode"], states["dimensions"], states["blank"]), ("ok", "ok", "ok"))
        self.assertEqual(self.states(self.source)["changed"], "warn")

    def test_wrong_size_and_blank_pictures_fail(self):
        self.assertEqual(self.states(encode(scene(800, 600), "PNG"))["dimensions"], "fail")
        self.assertEqual(self.states(encode(Image.new("RGB", (1024, 768), (7, 7, 7)), "PNG"))["blank"], "fail")
        self.assertEqual(self.states(b"not a picture"), {"decode": "fail"})

    def test_inpaint_pixels_outside_the_mask_are_compared(self):
        plan = {**self.plan, "mode": "inpaint"}
        mask = encode(Image.new("L", (1024, 768), 0), "PNG")
        drawn = Image.new("L", (1024, 768), 0)
        ImageDraw.Draw(drawn).rectangle((100, 100, 400, 400), fill=255)
        mask = encode(drawn, "PNG")
        result = scene(1024, 768)
        ImageDraw.Draw(result).rectangle((120, 120, 380, 380), fill=(0, 255, 0))             # inside the mask only
        good = self.states(encode(result, "PNG"), plan, mask)
        self.assertEqual((good["outside_mask"], good["inside_mask"]), ("ok", "ok"))
        ImageDraw.Draw(result).rectangle((800, 600, 900, 700), fill=(255, 0, 255))           # damage far outside
        self.assertEqual(self.states(encode(result, "PNG"), plan, mask)["outside_mask"], "warn")
        untouched = self.states(self.source, plan, mask)
        self.assertEqual((untouched["outside_mask"], untouched["inside_mask"]), ("ok", "warn"))

    def test_the_result_must_come_from_the_expected_template_and_mode(self):
        plan = {"mode": "inpaint", "model": "moss"}
        record = {"request": {"mode": "inpaint", "image_id": "a" * 32, "mask_id": "b" * 32, "model": "moss"}}
        states = {c["id"]: c["state"] for c in ie.result_checks(record, plan, "r", "a" * 32, "b" * 32)}
        self.assertEqual(set(states.values()), {"ok"})
        states = {c["id"]: c["state"] for c in ie.result_checks({"request": {**record["request"], "mode": "img2img", "image_id": "c" * 32}}, plan, "r", "a" * 32, "b" * 32)}
        self.assertEqual((states["mode"], states["template"]), ("fail", "fail"))


class VersionTree(unittest.TestCase):
    def test_labels_follow_the_tree_and_skip_failed_attempts(self):
        def row(identifier, parent, state="completed", created=0):
            return {"id": identifier, "parent_id": parent, "state": state, "created": created}
        rows = [row("o", None), row("a", "o", created=1), row("b", "o", created=2), row("c", "a", created=3), row("x", "o", "failed", created=4),
                row("d", "o", created=5), row("e", "c", created=6)]
        names = ie.labels(rows)
        self.assertEqual([names.get(k) for k in "abcdex"], ["Variante 1", "Variante 2", "Variante 1.1", "Variante 3", "Variante 1.1.1", None])


# ------------------------------------------------------------------------------------------------------------------ integration
def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def serve(port, directory, atelier_url):
    """The real studio. The GPU check follows the file <directory>/gpu_free."""
    dead = "http://127.0.0.1:9"
    os.environ.update(XDG_DATA_HOME=directory, XDG_CONFIG_HOME=directory, XDG_STATE_HOME=directory, CREATIVE_STUDIO_PORT=str(port),
                      CREATIVE_STUDIO_IMAGES=atelier_url, CREATIVE_STUDIO_ROUTER=dead, CREATIVE_STUDIO_RESEARCH=dead,
                      CREATIVE_STUDIO_WEB=str(ROOT / "packages/creative-studio/web/dist"))
    backend = runpy.run_path(str(ROOT / "libexec/llama-creative-studio"))["cmd_serve"].__globals__
    flag = Path(directory) / "gpu_free"
    backend["gpu_free"] = lambda **_: (flag.exists(), "gpu_occupied")
    backend["cmd_serve"]()


class Studio:
    def __init__(self, directory, atelier_url):
        self.directory, self.url, self.port, self.process = directory, atelier_url, free_port(), None
        Path(directory, "gpu_free").touch()

    def start(self):
        self.process = subprocess.Popen([sys.executable, __file__, "--serve", str(self.port), self.directory, self.url],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(150):
            try:
                self.call("GET", "/health")
                return self
            except (OSError, ValueError):
                time.sleep(0.2)
        raise RuntimeError("studio did not start")

    def stop(self):
        if self.process:
            self.process.terminate()
            self.process.wait(10)
            self.process = None

    def call(self, method, path, body=None, headers=None, raw=False):
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}/api{path}", None if body is None else json.dumps(body).encode(),
                                         {"Content-Type": "application/json", **(headers or {})}, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                data = response.read()
                return response.status, (data if raw else json.loads(data or b"{}"))
        except urllib.error.HTTPError as exc:
            data = exc.read()
            return exc.code, (data if raw else json.loads(data or b"{}"))

    def ok(self, method, path, body=None):
        status, doc = self.call(method, path, body)
        assert status < 300, (method, path, status, doc)
        return doc

    # ---- helpers -----------------------------------------------------------------------------------------------------
    def chat(self, title="Bildtest"):
        return self.ok("POST", "/sessions", {"title": title})["id"]

    def upload(self, raw, name="foto.png"):
        return self.ok("POST", "/chat-images", {"data": b64(raw), "name": name})

    def edit(self, session, text, source, **options):
        body = {"session_id": session, "request_id": uuid.uuid4().hex, "text": text, "source": source, **options}
        return self.call("POST", "/images/edit", body)

    def versions(self, session):
        return self.ok("GET", f"/sessions/{session}/image-versions")

    def wait(self, session, version_id, states=("completed", "failed", "cancelled"), timeout=40):
        end = time.time() + timeout
        while time.time() < end:
            found = next(v for v in self.versions(session) if v["id"] == version_id)
            if found["state"] in states:
                return found
            time.sleep(0.25)
        raise AssertionError(f"timeout, last state {found['state']}")


class IntegrationBase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.fake = FakeAtelier(delay=0.25)
        cls.studio = Studio(cls.tmp.name, cls.fake.url).start()
        cls.data = Path(cls.tmp.name) / "creative-studio"

    @classmethod
    def tearDownClass(cls):
        cls.studio.stop()
        cls.fake.close()
        cls.tmp.cleanup()

    def setUp(self):
        self.fake.busy = self.fake.down = False
        self.fake.models[:] = default_models()
        self.fake.models[0]["loaded"] = True
        Path(self.tmp.name, "gpu_free").touch()

    def jobs_posted(self):
        return len(self.fake.posted("/studio/api/jobs"))


class Uploads(IntegrationBase):
    def test_png_jpeg_and_webp_are_stored_privately_and_served_unchanged(self):
        for name, raw in (("a.png", png(900, 600)), ("b.jpg", encode(scene(900, 600), "JPEG")), ("c.webp", encode(scene(900, 600), "WEBP"))):
            info = self.studio.upload(raw, name)
            self.assertEqual((info["width"], info["height"], info["aspect"]), (900, 600, "3:2"), name)
            status, served = self.studio.call("GET", f"/chat-images/{info['id']}/file", raw=True)
            self.assertEqual(status, 200)
            self.assertEqual(hashlib.sha256(served).hexdigest(), info["sha256"])
            stored = self.data / "chat-images" / f"{info['id']}.png"
            self.assertEqual(stat.S_IMODE(stored.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(stored.parent.stat().st_mode), 0o700)

    def test_the_file_name_never_reaches_the_file_system(self):
        info = self.studio.upload(png(300, 300), "../../../../tmp/pwned.png")
        self.assertRegex(info["id"], r"^[a-f0-9]{32}$")
        self.assertNotIn("pwned", info["url"])
        self.assertEqual(sorted(p.name for p in (self.data / "chat-images").iterdir() if "pwned" in p.name), [])
        self.assertFalse(Path("/tmp/pwned.png").exists())

    def test_invalid_oversized_and_unknown_files_are_refused(self):
        cases = ((b"<html>hi</html>", 400, "image_invalid"), (encode(scene(100, 100), "GIF"), 415, "image_type_unsupported"),
                 (png(1600, 1200)[:300], 400, "image_invalid"), (encode(Image.new("L", (6000, 6000), 0), "PNG"), 413, "image_dimensions_too_large"),
                 (b"\x00" * (ie.MAX_BYTES + 10), 413, "image_too_large"))
        for raw, status, code in cases:
            got, doc = self.studio.call("POST", "/chat-images", {"data": b64(raw), "name": "x.png"})
            self.assertEqual((got, doc["error"]), (status, code))
        got, doc = self.studio.call("POST", "/chat-images", {"data": "###not base64###"})
        self.assertEqual((got, doc["error"]), (400, "image_invalid"))
        self.assertEqual(self.studio.call("POST", "/chat-images", {})[0], 413)

    def test_other_origins_and_malformed_ids_get_nothing(self):
        info = self.studio.upload(png(300, 300))
        status, doc = self.studio.call("POST", "/chat-images", {"data": b64(png(300, 300))}, headers={"Origin": "http://evil.example"})
        self.assertEqual(status, 403)
        for bad in ("../../etc/passwd", "g" * 32, "A" * 32, info["id"][:-1], "0" * 32):
            self.assertEqual(self.studio.call("GET", f"/chat-images/{bad}/file", raw=True)[0], 404, bad)

    def test_the_picture_survives_a_restart_of_the_studio(self):
        info = self.studio.upload(png(640, 480))
        self.studio.stop()
        self.studio.start()
        status, served = self.studio.call("GET", f"/chat-images/{info['id']}/file", raw=True)
        self.assertEqual((status, hashlib.sha256(served).hexdigest()), (200, info["sha256"]))


class Editing(IntegrationBase):
    def source(self, raw=None):
        return {"file_id": self.studio.upload(raw or png(1600, 1200))["id"]}

    def run_edit(self, session, text, source, **options):
        status, doc = self.studio.edit(session, text, source, **options)
        self.assertIn(status, (200, 202), doc)
        return doc, self.studio.wait(session, doc["version_id"])

    def last_job(self):
        return list(self.fake.jobs.values())[-1]

    def test_a_plain_instruction_without_a_preset_edits_the_picture(self):
        session, source = self.studio.chat(), self.source()
        doc, version = self.run_edit(session, "Ändere nur die Beleuchtung zu Sonnenuntergang.", source)
        self.assertEqual((version["state"], version["mode"], version["model"], version["size"]), ("completed", "img2img", "moss", "1024x768"))
        self.assertIsNone(version["preset"])
        request = self.last_job()["request"]
        self.assertEqual((request["mode"], request["preset"], request["size"]), ("img2img", "none", "1024x768"))
        self.assertEqual(len(self.fake.posted("/studio/api/uploads")) >= 1, True)
        template = self.fake.uploads[request["image_id"]]
        self.assertEqual(template["size"], [1024, 768])                              # the working copy, not the 1600 px original
        self.assertEqual({c["id"]: c["state"] for c in version["checks"]}["template"], "ok")
        self.assertEqual(version["params"]["seed"], request["seed"])
        self.assertTrue(version["atelier_image_id"])
        messages = self.studio.ok("GET", f"/sessions/{session}/messages")
        self.assertEqual([m["role"] for m in messages], ["user", "assistant"])
        self.assertEqual(messages[0]["meta"]["images"][0]["version_id"], version["parent_id"])
        self.assertEqual((messages[1]["meta"]["kind"], messages[1]["meta"]["job_id"]), ("image-edit", doc["id"]))

    def test_the_original_is_never_changed_and_every_variant_is_traceable(self):
        session, source = self.studio.chat(), self.source()
        original = (self.data / "chat-images" / f"{source['file_id']}.png").read_bytes()
        _, first = self.run_edit(session, "Verwandle dieses Bild in eine Anime-Illustration.", source)
        _, second = self.run_edit(session, "Ändere nur die Farben.", source)
        versions = {v["id"]: v for v in self.studio.versions(session)}
        root = first["parent_id"]
        self.assertEqual(versions[root]["label"], "Original")
        self.assertEqual((first["label"], second["label"]), ("Variante 1", "Variante 2"))
        self.assertEqual(second["parent_id"], root)
        self.assertEqual(len({v["root_id"] for v in versions.values()}), 1)
        self.assertEqual((self.data / "chat-images" / f"{source['file_id']}.png").read_bytes(), original)
        # An edit of an earlier result needs its version: the studio refuses a source that does not belong to it.
        status, doc = self.studio.edit(session, "Mach es heller.", {"file_id": source["file_id"], "version_id": first["id"]})
        self.assertEqual((status, doc["error"]), (409, "image_source_mismatch"))
        got = self.studio.ok("POST", "/chat-images/from", {"version_id": first["id"]})
        _, third = self.run_edit(session, "Etwas wärmer.", {"file_id": got["id"], "version_id": first["id"]})
        self.assertEqual((third["parent_id"], third["label"]), (first["id"], "Variante 1.1"))
        for version in (first, second, third):
            self.assertTrue(version["instruction"] and version["model"] and version["mode"] and version["size"] and version["job_id"] and version["created"])
            self.assertTrue(version["params"]["seed"] is not None and version["atelier_image_id"])

    def test_a_preset_is_optional_and_comes_from_the_current_catalog(self):
        session, source = self.studio.chat(), self.source()
        options = self.studio.ok("GET", "/images/edit-options")
        self.assertEqual(options["modes"], {"img2img": 5, "inpaint": 5})
        self.assertTrue(any(p["id"] == "anime" and p["kind"] == "atelier" and p["available"] for p in options["presets"]))
        self.assertTrue(any(p["id"] == "graphic-novel" and p["kind"] == "profile" for p in options["presets"]))
        _, version = self.run_edit(session, "Mach das schöner.", source, preset={"kind": "atelier", "id": "anime"})
        request = self.last_job()["request"]
        self.assertEqual((request["preset"], version["preset"]["name"]), ("anime", "Anime · cel shading"))
        self.assertIn("anime illustration", request["prompt"])
        self.assertEqual(request["negative_prompt"], "photorealistic, 3d render")
        _, version = self.run_edit(session, "Mach das schöner.", source, preset={"kind": "profile", "id": "low-poly-concept-art"})
        self.assertEqual(version["model"], "moss")
        self.assertIn("retro low poly game art", self.last_job()["request"]["prompt"])

    def test_a_preset_whose_model_cannot_edit_is_refused_before_anything_starts(self):
        self.fake.unverify("anima", "img2img")
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach das schöner.", source, preset={"kind": "profile", "id": "anima-aesthetic"})
        self.assertEqual((status, doc["error"]), (409, "preset_model_unverified"))
        self.assertEqual(self.jobs_posted(), before)
        self.assertEqual(self.studio.ok("GET", f"/sessions/{session}/messages"), [])
        options = self.studio.ok("GET", "/images/edit-options")
        listed = next(p for p in options["presets"] if p["id"] == "anima-aesthetic")
        self.assertEqual(listed["verified_modes"], ["inpaint"])                          # only editing with a marked area is verified for it

    def test_an_unverified_editing_mode_is_not_unlocked_silently(self):
        for model in ("moss", "anima", "z-image", "z-image-turbo", "flux-pixel"):
            self.fake.unverify(model, "img2img", "inpaint")
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach es heller.", source)
        self.assertEqual((status, doc["error"]), (409, "no_verified_model"))
        self.assertEqual(self.jobs_posted(), before)
        status, doc = self.studio.edit(session, "Mach es heller.", source, advanced={"model": "moss"})
        self.assertEqual((status, doc["error"]), (409, "model_mode_unverified"))

    def test_a_model_without_inpaint_is_skipped_and_none_means_an_honest_error(self):
        session, source = self.studio.chat(), self.source()
        for model in ("moss", "anima"):
            self.fake.unverify(model, "inpaint")
        mask = {"data": b64(mask_png(800, 600, [(0.6, 0.3, 0.9, 0.7)]))}
        _, version = self.run_edit(session, "Entferne den Transporter im Hintergrund.", source, mask=mask)
        self.assertEqual((version["mode"], version["model"]), ("inpaint", "z-image"))
        for model in ("z-image", "z-image-turbo", "flux-pixel"):
            self.fake.unverify(model, "inpaint")
        status, doc = self.studio.edit(session, "Entferne den Transporter im Hintergrund.", source, mask=mask)
        self.assertEqual((status, doc["error"]), (409, "no_verified_model"))

    def test_the_mask_reaches_the_service_on_the_right_pixels_and_the_rest_stays_identical(self):
        session, source = self.studio.chat(), self.source()
        # The drawn area covers the blue disc of the original (right side, 60-90 % wide, 30-70 % high).
        mask = {"data": b64(mask_png(1000, 750, [(0.6, 0.3, 0.9, 0.7)]))}
        doc, version = self.run_edit(session, "Entferne den Transporter im Hintergrund.", source, mask=mask)
        request = self.last_job()["request"]
        self.assertEqual((request["mode"], version["mode"]), ("inpaint", "inpaint"))
        sent = Image.open(io.BytesIO(self.fake.uploads[request["mask_id"]]["png"])).convert("L")
        self.assertEqual(sent.size, (1024, 768))
        left, top, right, bottom = sent.getbbox()
        for got, want in zip((left, top, right, bottom), (0.6 * 1024, 0.3 * 768, 0.9 * 1024, 0.7 * 768)):
            self.assertAlmostEqual(got, want, delta=2)
        template = Image.open(io.BytesIO(self.fake.uploads[request["image_id"]]["png"])).convert("RGB")
        box = template.getpixel((int(0.75 * 1024), int(0.5 * 768)))                    # the blue disc is under the mask
        self.assertGreater(box[2], box[0])
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual((states["composed"], states["mask_used"]), ("ok", "ok"))                  # composed into the original through the mask
        self.assertEqual(version["size"], "1600x1200")                                               # the original's own resolution, not the 1024x768 working copy
        self.assertGreaterEqual(request["strength"], 0.9)
        self.assertEqual(request["negative_prompt"], "Transporter")
        self.assertAlmostEqual(version["params"]["plan"]["mask_share"], 0.3 * 0.4, delta=0.01)

    def test_damage_outside_the_mask_is_flagged_not_hidden(self):
        session, source = self.studio.chat(), self.source()
        mask = {"data": b64(mask_png(800, 600, [(0.6, 0.3, 0.9, 0.7)]))}
        _, version = self.run_edit(session, "Entferne die Person rechts.", source, mask=mask, advanced={"prompt": "an empty street {{leak}}"})
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual((version["state"], states["composed"], states["service_outside_mask"]), ("completed", "ok", "info"))   # the damage was thrown away, and said

    def test_a_local_instruction_without_a_mask_asks_instead_of_guessing(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Entferne den Transporter im Hintergrund.", source)
        self.assertEqual((status, doc["needs"], doc["operation"]), (200, "mask", "remove"))
        self.assertEqual(doc["source"]["width"], 1600)
        self.assertEqual(self.studio.ok("GET", f"/sessions/{session}/messages"), [])         # nothing stored, nothing started
        self.assertEqual(self.jobs_posted(), before)
        _, version = self.run_edit(session, "Entferne den Transporter im Hintergrund.", source, scope="global")
        self.assertEqual(version["mode"], "img2img")                                          # the user chose to edit the whole picture
        self.assertTrue(any(c["id"] == "changed" for c in version["checks"]))

    def test_a_strength_is_only_sent_when_the_model_supports_it(self):
        session, source = self.studio.chat(), self.source()
        self.fake.model("moss")["edit"] = {}
        _, version = self.run_edit(session, "Mach es dramatischer.", source, advanced={"strength": 0.5})
        self.assertNotIn("strength", self.fake.jobs[version["job_id"]]["submission"])
        self.fake.model("moss")["edit"] = {"strength": 0.75}
        _, version = self.run_edit(session, "Mach es dramatischer.", source, advanced={"strength": 0.5})
        self.assertEqual(self.fake.jobs[version["job_id"]]["submission"]["strength"], 0.5)

    def test_unsupported_requests_are_refused_with_a_reason_and_nothing_runs(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        for text, code in (("Was ist auf dem Bild zu sehen?", "description_unavailable"),):
            status, doc = self.studio.edit(session, text, source)
            self.assertEqual((status, doc["refused"]), (200, code))
        self.assertEqual(self.jobs_posted(), before)
        messages = self.studio.ok("GET", f"/sessions/{session}/messages")
        self.assertEqual([m["role"] for m in messages], ["user", "assistant"])
        self.assertIn("Bilderkennungsmodell", messages[1]["content"])
        self.assertNotIn("kind", {k: 1 for k in messages[0]["meta"]})

    def test_a_request_id_makes_a_retry_safe(self):
        session, source = self.studio.chat(), self.source()
        body = {"session_id": session, "request_id": uuid.uuid4().hex, "text": "Mach es heller.", "source": source}
        first = self.studio.call("POST", "/images/edit", body)
        second = self.studio.call("POST", "/images/edit", body)
        self.assertEqual((first[0], second[0]), (202, 200))
        self.assertEqual(first[1]["version_id"], second[1]["version_id"])
        self.studio.wait(session, first[1]["version_id"])
        self.assertEqual(len([m for m in self.studio.ok("GET", f"/sessions/{session}/messages") if m["role"] == "assistant"]), 1)
        self.assertEqual(len([v for v in self.studio.versions(session) if v["kind"] == "edit"]), 1)
        self.assertEqual(sum(1 for job in self.fake.jobs.values() if job["id"] == body["request_id"]), 1)
        status, doc = self.studio.call("POST", "/images/edit", {**body, "text": "Mach es dunkler."})
        self.assertEqual((status, doc["error"]), (409, "edit_request_conflict"))

    def test_the_job_runs_longer_than_a_browser_wait_without_a_second_job(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach es heller. {{slow}}", source)
        time.sleep(1.0)
        running = next(v for v in self.studio.versions(session) if v["id"] == doc["version_id"])
        self.assertIn(running["state"], ("waiting", "running"))
        done = self.studio.wait(session, doc["version_id"], timeout=60)
        self.assertEqual(done["state"], "completed")
        self.assertEqual(self.jobs_posted(), before + 1)

    def test_the_image_service_is_not_reachable(self):
        session, source = self.studio.chat(), self.source()
        self.fake.down = True
        status, doc = self.studio.edit(session, "Mach es heller.", source)
        self.assertEqual((status, doc["error"]), (502, "image_service_unreachable"))
        self.assertEqual(self.studio.ok("GET", f"/sessions/{session}/messages"), [])
        options = self.studio.ok("GET", "/images/edit-options")
        self.assertEqual((options["available"], options["service"]), (True, "image_service_unreachable"))
        self.fake.down = False

    def test_the_service_goes_away_after_the_job_was_accepted_and_the_job_waits(self):
        session, source = self.studio.chat(), self.source()
        Path(self.tmp.name, "gpu_free").unlink()
        status, doc = self.studio.edit(session, "Mach es heller.", source)
        self.fake.down = True
        Path(self.tmp.name, "gpu_free").touch()
        time.sleep(3)
        waiting = next(v for v in self.studio.versions(session) if v["id"] == doc["version_id"])
        self.assertEqual(waiting["state"], "waiting")
        self.fake.down = False
        self.assertEqual(self.studio.wait(session, doc["version_id"])["state"], "completed")

    def test_a_busy_gpu_keeps_the_job_waiting_until_it_is_free(self):
        session, source = self.studio.chat(), self.source()
        Path(self.tmp.name, "gpu_free").unlink()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach es heller.", source)
        time.sleep(3)
        task = next(t for t in self.studio.ok("GET", "/tasks")["tasks"] if t["id"] == doc["id"])
        self.assertEqual((task["status"], task["waiting"]["reason"]), ("waiting_for_resources", "gpu_occupied"))
        self.assertEqual(self.jobs_posted(), before)
        Path(self.tmp.name, "gpu_free").touch()
        self.assertEqual(self.studio.wait(session, doc["version_id"])["state"], "completed")

    def test_a_failed_job_keeps_everything_that_exists(self):
        session, source = self.studio.chat(), self.source()
        _, good = self.run_edit(session, "Mach es heller.", source)
        _, bad = self.run_edit(session, "Mach es dunkler. {{fail}}", source)
        self.assertEqual(bad["state"], "failed")
        self.assertIn("simulated", bad["error"])
        versions = {v["id"]: v for v in self.studio.versions(session)}
        self.assertEqual(versions[good["id"]]["state"], "completed")
        self.assertEqual(versions[good["parent_id"]]["state"], "original")
        self.assertEqual(self.studio.call("GET", f"/images/files/{good['atelier_image_id']}", raw=True)[0], 200)
        self.assertEqual(versions[bad["id"]]["label"], "Versuch")                          # a failed attempt takes no variant number

    def test_a_restart_of_the_image_service_fails_the_job_and_does_not_repeat_it(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach es heller. {{slow}}", source)
        self.assertEqual(status, 202)
        deadline = time.time() + 20
        while time.time() < deadline and self.fake.jobs.get(doc["id"], {}).get("status") not in ("loading", "generating"):
            time.sleep(0.2)
        self.fake.restart()
        done = self.studio.wait(session, doc["version_id"])
        self.assertEqual(done["state"], "failed")
        self.assertIn("service stopped", done["error"])
        self.assertEqual(self.jobs_posted(), before + 1)                                    # the failed job was not submitted again

    def test_a_restart_of_the_studio_during_a_job_finishes_it_once(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Mach es heller. {{slow}}", source)
        deadline = time.time() + 20
        while time.time() < deadline and self.fake.jobs.get(doc["id"], {}).get("status") not in ("loading", "generating"):
            time.sleep(0.2)
        self.studio.stop()
        self.studio.start()
        done = self.studio.wait(session, doc["version_id"], timeout=90)
        self.assertEqual(done["state"], "completed")
        self.assertEqual(self.jobs_posted(), before + 1)
        self.assertEqual(len(self.studio.ok("GET", f"/sessions/{session}/messages")), 2)

    def test_a_failed_edit_can_be_repeated_with_a_new_seed(self):
        session, source = self.studio.chat(), self.source()
        _, bad = self.run_edit(session, "Mach es dunkler. {{fail}}", source)
        status, doc = self.studio.call("POST", "/images/edit", {"session_id": session, "request_id": uuid.uuid4().hex, "retry_of": bad["id"], "text": "Mach es dunkler."})
        self.assertEqual(status, 202)
        again = self.studio.wait(session, doc["version_id"])
        self.assertEqual((again["model"], again["size"], again["parent_id"]), (bad["model"], bad["size"], bad["parent_id"]))
        self.assertNotEqual(again["params"]["seed"], bad["params"]["seed"])

    def test_a_picture_of_an_earlier_answer_becomes_the_source_of_an_edit(self):
        session = self.studio.chat()
        job = self.fake.submit({"model": "moss", "prompt": "a cat", "size": "1024x768"}, None)[1]
        deadline = time.time() + 20
        while time.time() < deadline and self.fake.jobs[job["id"]]["status"] != "completed":
            time.sleep(0.2)
        got = self.studio.ok("POST", "/chat-images/from", {"atelier_image_id": job["id"]})
        self.assertEqual((got["origin"], got["atelier_id"], got["aspect"]), ("generated", job["id"], "4:3"))
        self.assertEqual(self.studio.ok("POST", "/chat-images/from", {"atelier_image_id": job["id"]})["id"], got["id"])
        _, version = self.run_edit(session, "Mach es heller.", {"file_id": got["id"]})
        root = next(v for v in self.studio.versions(session) if v["id"] == version["parent_id"])
        self.assertEqual((root["kind"], root["label"]), ("generated", "Original (erzeugtes Bild)"))
        status, doc = self.studio.call("POST", "/chat-images/from", {"atelier_image_id": "f" * 32})
        self.assertEqual(status, 404)

    def test_a_plain_follow_up_edits_the_last_result_and_other_requests_are_left_alone(self):
        session, source = self.studio.chat(), self.source()
        _, first = self.run_edit(session, "Verwandle dieses Bild in eine Anime-Illustration.", source)
        body = {"workflow": "chat", "session_id": session, "request_id": uuid.uuid4().hex, "text": "etwas wärmer", "mode": "auto", "default_lang": "de"}
        status, doc = self.studio.call("POST", "/chat/dispatch", body)
        self.assertEqual((status, doc["handled"]), (202, True), doc)
        follow = self.studio.wait(session, doc["version_id"])
        self.assertEqual((follow["parent_id"], follow["label"]), (first["id"], "Variante 1.1"))
        before = len(self.studio.versions(session))
        for text in ("Schreibe eine Geschichte über einen Drachen.", "Erkläre mir den Unterschied zwischen RAM und VRAM."):
            self.studio.call("POST", "/chat/dispatch", {**body, "request_id": uuid.uuid4().hex, "text": text})
        self.assertEqual(len(self.studio.versions(session)), before)

    def test_the_task_list_shows_the_edit_with_model_and_real_state(self):
        session, source = self.studio.chat(), self.source()
        doc, version = self.run_edit(session, "Mach es heller.", source)
        task = next(t for t in self.studio.ok("GET", "/tasks")["tasks"] if t["id"] == doc["id"])
        self.assertEqual((task["type"], task["status"], task["model"]), ("image", "completed", "moss"))
        self.assertEqual(task["facts"]["image_id"], version["atelier_image_id"])

    def test_the_stored_pictures_are_part_of_the_chats_backup_directory(self):
        self.studio.upload(png(400, 300))
        self.assertTrue(any((self.data / "chat-images").glob("*.png")))



# ------------------------------------------------------------------------------------------------------------------ local operations
import numpy as np                                            # noqa: E402
import creative_studio_imagelocal as il                       # noqa: E402

MUG = (500, 330, 760, 620)                                    # the mug body, in a 1200 x 800 picture
SHIRT = (80, 520, 380, 800)
FACE = (140, 230, 330, 470)


def mug_picture(width=1200, height=800):
    """A dark blue mug with shading, a specular band and a handle, on a brown table in front of a beige wall; a person's face and a white shirt on the left.

    Built from arrays so the shading is a real gradient: the recolouring must keep it."""
    rng = np.random.default_rng(3)
    pixels = np.zeros((height, width, 3), dtype=np.float64)
    pixels[:] = (214, 200, 178)                                                    # wall
    pixels[height // 2 + 60:, :] = (128, 84, 50)                                   # wooden table
    pixels[height // 2 + 60:, :] += rng.normal(0, 6, (height - height // 2 - 60, width, 1))
    left, top, right, bottom = MUG
    x = np.linspace(-1, 1, right - left)[None, :]
    shade = 0.35 + 0.65 * np.cos(x * 1.2) ** 2 - 0.1 * (x > 0.5)
    body = np.array([36, 62, 118])[None, None, :] * shade[..., None]
    body = np.broadcast_to(body, (bottom - top, right - left, 3)).copy()
    body[:, int((right - left) * 0.18):int((right - left) * 0.26)] = (170, 178, 196)    # a bright, nearly colourless reflection
    pixels[top:bottom, left:right] = body
    pixels[top + 60:top + 220, right:right + 44] = (30, 52, 100)                  # the handle
    pixels[top + 90:top + 190, right + 14:right + 44 - 14] = pixels[top + 90, right + 60:right + 61]   # its opening shows the table
    l2, t2, r2, b2 = SHIRT
    pixels[t2:b2, l2:r2] = (235, 235, 238) * (0.8 + 0.2 * np.linspace(0, 1, r2 - l2)[None, :, None])
    image = Image.fromarray(np.clip(pixels, 0, 255).astype(np.uint8), "RGB")
    draw = ImageDraw.Draw(image)
    draw.ellipse(FACE, fill=(224, 172, 140))                                       # a face
    draw.ellipse((FACE[0] - 6, FACE[1] - 30, FACE[2] + 6, FACE[1] + 70), fill=(90, 55, 30))    # hair
    return image


def box_mask(width, height, box, margin=0):
    mask = Image.new("RGB", (width, height), (0, 0, 0))
    ImageDraw.Draw(mask).rectangle((box[0] - margin, box[1] - margin, box[2] + margin - 1, box[3] + margin - 1), fill=(255, 255, 255))   # the box is half-open, like a slice
    return encode(mask, "PNG")


def lab_of(array):
    return il._to_lab(np.asarray(array, dtype=np.float64))


class LocalOperations(unittest.TestCase):
    """Test A and B of the commission as unit tests: only the marked object changes, and the rest of the picture is the original, byte for byte."""

    @classmethod
    def setUpClass(cls):
        cls.original = encode(mug_picture(), "PNG")
        cls.array = np.asarray(mug_picture())

    def test_the_mug_is_recoloured_and_every_pixel_outside_the_mask_is_the_original(self):
        # A sloppy brush stroke: it covers the mug, a strip of wall and a strip of table.
        mask = box_mask(1200, 800, MUG, margin=24)
        result, report = il.recolor(self.original, mask, (255, 204, 0), feather=3, from_rgb=(20, 40, 120))
        got = np.asarray(Image.open(io.BytesIO(result)).convert("RGB"))
        self.assertEqual(got.shape, self.array.shape)
        marked = np.asarray(Image.open(io.BytesIO(mask)).convert("L")) >= 128
        self.assertTrue(np.array_equal(got[~marked], self.array[~marked]))                  # outside the mask: identical, not close
        left, top, right, bottom = MUG
        body = (slice(top + 12, bottom - 12), slice(left + 12, right - 12))
        before_lab, after_lab = lab_of(self.array[body]), lab_of(got[body])
        hue = np.degrees(np.arctan2(after_lab[..., 2], after_lab[..., 1]))
        wanted = il._to_lab(np.array([[255, 204, 0]], dtype=float))[0]
        yellow = np.degrees(np.arctan2(wanted[2], wanted[1]))
        coloured = np.hypot(after_lab[..., 1], after_lab[..., 2]) > 25
        self.assertGreater(coloured.mean(), 0.8)
        self.assertLess(abs(((hue[coloured] - yellow + 180) % 360 - 180)).mean(), 12)        # the mug is yellow
        # Light and shade stay: the new lightness follows the old one.
        ranks = lambda values: values.ravel().argsort().argsort().astype(float)                # noqa: E731  (the lights are compressed, so compare the order)
        self.assertGreater(float(np.corrcoef(ranks(before_lab[..., 0]), ranks(after_lab[..., 0]))[0, 1]), 0.95)
        # The wall and the table inside the sloppy mask are not the mug: they stay (almost) as they were.
        strip = np.zeros(marked.shape, dtype=bool)
        strip[top - 24:top - 4, left:right] = True                                            # wall above the mug, inside the mask
        strip[bottom + 4:bottom + 24, left:right] = True                                      # table below it, inside the mask
        self.assertLess(np.abs(got[strip].astype(int) - self.array[strip].astype(int)).mean(), 8)
        self.assertTrue(report["gated"])

    def test_the_transition_zone_lives_inside_the_mask(self):
        mask = box_mask(1200, 800, MUG)
        result, _ = il.recolor(self.original, mask, (200, 30, 30), feather=6, from_rgb=(20, 40, 120))
        got = np.asarray(Image.open(io.BytesIO(result)).convert("RGB")).astype(int)
        left, top, right, bottom = MUG
        outside_ring = np.zeros(got.shape[:2], dtype=bool)
        outside_ring[top - 10:bottom + 10, left - 10:right + 10] = True
        outside_ring[top:bottom, left:right] = False
        self.assertEqual(int(np.abs(got[outside_ring] - self.array[outside_ring].astype(int)).sum()), 0)
        edge = got[top + 40, left]                                                            # the first column inside: hardly changed yet
        centre = got[top + 40, left + 100]
        change = lambda now, was: int(np.abs(now.astype(int) - was.astype(int)).sum())        # noqa: E731
        self.assertLess(change(edge, self.array[top + 40, left]), change(centre, self.array[top + 40, left + 100]) // 3)

    def test_a_shirt_changes_colour_and_face_hair_and_wall_do_not(self):
        mask = box_mask(1200, 800, SHIRT)
        result, report = il.recolor(self.original, mask, (200, 30, 30), feather=3)
        got = np.asarray(Image.open(io.BytesIO(result)).convert("RGB"))
        left, top, right, bottom = SHIRT
        centre = lab_of(got[top + 20:bottom - 20, left + 20:right - 20])
        self.assertGreater(float(np.hypot(centre[..., 1], centre[..., 2]).mean()), 40)          # a white shirt turned red
        self.assertGreater(float(centre[..., 1].mean()), 30)
        for box in (FACE, (0, 0, 1200, 500), (500, 330, 800, 620)):                             # face and hair, the wall, the mug
            region = (slice(box[1], box[3]), slice(box[0], box[2]))
            self.assertTrue(np.array_equal(got[region], self.array[region]), box)
        self.assertFalse(report["gated"])                                                       # a neutral object: no hue to follow, every marked pixel counts

    def test_the_check_measures_the_wish_not_the_code(self):
        mask = box_mask(1200, 800, MUG, margin=10)
        result, _ = il.recolor(self.original, mask, (255, 204, 0), from_rgb=(20, 40, 120))
        states = {c["id"]: c["state"] for c in il.verify_recolor(self.original, result, mask, (255, 204, 0))}
        self.assertEqual((states["outside_mask"], states["content"], states["inside_mask"]), ("ok", "ok", "ok"))
        # Against another wish the same file fails the measurement: the check looks at the pixels.
        states = {c["id"]: c["state"] for c in il.verify_recolor(self.original, result, mask, (30, 80, 220))}
        self.assertEqual(states["content"], "warn")
        # And a result that changed a pixel outside the mask fails.
        spoiled = np.asarray(Image.open(io.BytesIO(result)).convert("RGB")).copy()
        spoiled[5, 5] = (1, 2, 3)
        states = {c["id"]: c["state"] for c in il.verify_recolor(self.original, encode(Image.fromarray(spoiled), "PNG"), mask, (255, 204, 0))}
        self.assertEqual(states["outside_mask"], "fail")

    def test_a_bad_mask_is_refused_not_guessed(self):
        for mask, code in ((box_mask(1200, 800, (0, 0, 2, 2)), "mask_empty"), (box_mask(600, 800, (10, 10, 300, 300)), "mask_size_mismatch"), (b"not a png", "mask_invalid")):
            with self.assertRaises(il.LocalEditError) as caught:
                il.recolor(self.original, mask, (255, 204, 0))
            self.assertEqual(str(caught.exception), code)

    def test_cutout_keeps_the_subject_and_makes_the_rest_transparent(self):
        mask = box_mask(1200, 800, MUG)
        result, report = il.cutout(self.original, mask, feather=2)
        with Image.open(io.BytesIO(result)) as opened:
            self.assertEqual((opened.mode, opened.size), ("RGBA", (1200, 800)))
            data = np.asarray(opened)
        marked = np.asarray(Image.open(io.BytesIO(mask)).convert("L")) >= 128
        self.assertEqual(int(data[~marked][:, 3].max()), 0)
        self.assertTrue(np.array_equal(data[marked][:, :3], self.array[marked]))                 # colours untouched, only the alpha channel changes
        self.assertEqual(int(data[MUG[1] + 100, MUG[0] + 100, 3]), 255)
        states = {c["id"]: c["state"] for c in il.verify_cutout(self.original, result, mask)}
        self.assertEqual((states["outside_mask"], states["colour"]), ("ok", "ok"))

    def test_rotating_mirroring_resizing_and_cropping_are_exact(self):
        original = Image.open(io.BytesIO(self.original)).convert("RGB")
        result, _ = il.transform(self.original, {"kind": "rotate", "degrees": 90})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(result))), np.asarray(original.transpose(Image.Transpose.ROTATE_270))))
        result, _ = il.transform(self.original, {"kind": "rotate", "degrees": 180})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(result))), np.asarray(original.transpose(Image.Transpose.ROTATE_180))))
        result, _ = il.transform(self.original, {"kind": "flip", "axis": "horizontal"})
        self.assertTrue(np.array_equal(np.asarray(Image.open(io.BytesIO(result))), np.asarray(original.transpose(Image.Transpose.FLIP_LEFT_RIGHT))))
        result, _ = il.transform(self.original, {"kind": "resize", "width": 600, "height": 400})
        self.assertEqual(Image.open(io.BytesIO(result)).size, (600, 400))
        result, _ = il.transform(self.original, {"kind": "crop", "aspect": [1, 1]})
        self.assertEqual(Image.open(io.BytesIO(result)).size, (800, 800))
        result, report = il.transform(self.original, {"kind": "crop", "box": True}, box_mask(1200, 800, MUG))
        self.assertEqual(Image.open(io.BytesIO(result)).size, (MUG[2] - MUG[0], MUG[3] - MUG[1]))
        for check in il.verify_transform(self.original, il.transform(self.original, {"kind": "rotate", "degrees": 90})[0], {"kind": "rotate", "degrees": 90}):
            self.assertNotEqual(check["state"], "fail", check)

    def test_an_inpainted_result_is_composed_into_the_original_at_its_own_resolution(self):
        big = encode(mug_picture(1600, 1067), "PNG")
        original = np.asarray(Image.open(io.BytesIO(big)).convert("RGB"))
        working = Image.fromarray(np.random.default_rng(5).integers(0, 255, (768, 1024, 3), dtype=np.uint8), "RGB")      # the service's redraw, anything
        mask = box_mask(1600, 1067, (640, 400, 1000, 760))
        fit = ie.fit(1600, 1067, [(1024, 768)])
        composed, report = il.compose_inpaint(big, encode(working, "PNG"), mask, fit, feather=8)
        got = np.asarray(Image.open(io.BytesIO(composed)).convert("RGB"))
        self.assertEqual(got.shape, original.shape)                                               # not the 1024-pixel working copy
        marked = np.asarray(Image.open(io.BytesIO(mask)).convert("L")) >= 128
        self.assertTrue(np.array_equal(got[~marked], original[~marked]))
        self.assertGreater(int((got[marked] != original[marked]).any(axis=-1).mean() * 100), 80)
        states = {c["id"]: c["state"] for c in il.verify_composed(big, composed, mask)}
        self.assertEqual(states["composed"], "ok")

    def test_colour_words_are_read_in_german_and_english(self):
        for text, rgb in (("in einen kräftig sonnengelben Becher", (255, 204, 0)), ("Färbe das T-Shirt rot", (210, 30, 30)), ("make the car #00ff00", (0, 255, 0)),
                          ("Mach den Becher gelb statt blau", (255, 214, 10)), ("den dunkelblauen Becher in einen gelben", (255, 214, 10))):
            self.assertEqual(il.parse_color(text)[0], rgb, text)
        self.assertEqual(il.parse_color("Mach das Bild wärmer")[0], None)
        self.assertEqual(il.parse_source_color("Ändere den dunkelblauen Becher in einen gelben")[0], il.COLORS["dunkelblau"])
        self.assertEqual(il.parse_source_color("Mach den Becher gelb statt blau")[0], il.COLORS["blau"])

    def test_without_numpy_the_local_operations_say_so_instead_of_falling_back_to_a_model(self):
        saved = il.np
        try:
            il.np = None
            plan = ie.plan("Färbe das T-Shirt rot", catalog={}, source={"width": 1200, "height": 800, "model": None}, mask_share=0.1)
            self.assertEqual(plan["refused"], "local_tools_unavailable")
        finally:
            il.np = saved


class Routing(unittest.TestCase):
    """What the instruction means. The stored job of the failed run had asked for a recolour; the router read it as a lighting change."""
    REAL = ("Bearbeite das hochgeladene Bild.\n\nÄndere ausschließlich den dunkelblauen Kaffeebecher rechts auf dem Tisch in einen kräftig sonnengelben Becher.\n\n"
            "Behalte Form, Größe, Position, Henkel, Lichtreflexionen und Schatten des Bechers bei. Passe die Reflexionen natürlich an die neue Farbe an.\n\n"
            "Alle anderen Bildbereiche sollen möglichst unverändert bleiben. Besonders die beiden Personen, ihre Gesichter, Hände, Kleidung, der offene Lernordner und der "
            "Hintergrund dürfen sich nicht verändern.\n\nVerwende kein Preset und behalte die ursprüngliche Bildgröße und das Seitenverhältnis bei.")

    def test_the_failed_instruction_is_a_local_recolour_not_a_lighting_change(self):
        info = ie.classify(self.REAL)
        self.assertEqual((info["operation"], info["scope"], info["engine"]), ("recolor", "local", "local"))
        self.assertEqual((info["color"], info["from_color"]), ("#ffcc00", "#142878"))
        self.assertIn("Kaffeebecher", info["object"])
        self.assertTrue(info["exclusive"])

    def test_the_four_kinds_of_edit(self):
        read = lambda text: (ie.classify(text)["operation"], ie.classify(text)["engine"])      # noqa: E731
        self.assertEqual(read("Färbe das T-Shirt rot."), ("recolor", "local"))                  # local recolour
        self.assertEqual(read("Entferne das Fahrrad im Hintergrund."), ("remove", "model"))     # local inpaint
        self.assertEqual(read("Ändere die Tageszeit auf Abend."), ("lighting", "model"))        # global edit
        self.assertEqual(read("Verwandle das Bild in eine Anime-Illustration."), ("style", "model"))
        self.assertEqual(read("Drehe das Bild um 90 Grad."), ("transform", "local"))            # simple operation
        self.assertEqual(read("Skaliere das Bild auf 50 %."), ("transform", "local"))
        self.assertEqual(read("Schneide das Bild auf 16:9 zu."), ("transform", "local"))
        self.assertEqual(read("Mach den Hintergrund transparent."), ("cutout", "local"))

    def test_a_named_part_is_never_a_global_edit_and_the_whole_picture_never_needs_a_mask(self):
        for text in ("Mach den Becher größer.", "Mach den Himmel dramatischer.", "Ändere das Kleid in ein Hemd."):
            info = ie.classify(text)
            self.assertEqual(info["scope"], "local", text)
        for text in ("Mach das Bild düsterer.", "Ändere nur die Beleuchtung: Es soll Nacht sein.", "Mach es heller.", "Wandle das Foto in Schwarzweiß um."):
            self.assertNotEqual(ie.classify(text)["scope"], "local", text)

    def test_no_numpy_free_path_for_what_needs_a_mask(self):
        source = {"width": 1672, "height": 941, "model": None}
        plan = ie.plan(self.REAL, catalog={}, source=source)                                      # no catalog needed: nothing is generated
        self.assertEqual((plan["needs"], plan["purpose"]), ("mask", "recolor"))
        plan = ie.plan(self.REAL, catalog={}, source=source, mask_share=0.04)
        self.assertEqual((plan["engine"], plan["mode"], plan["model"], plan["size"], plan["strength"]), ("local", "recolor", "local", "1672x941", None))
        self.assertEqual(plan["local"]["color"], "#ffcc00")
        plan = ie.plan("Färbe den Becher.", catalog={}, source=source, mask_share=0.04)
        self.assertEqual(plan["needs"], "color")                                                  # the manual colour choice is offered
        plan = ie.plan("Färbe den Becher.", catalog={}, source=source, mask_share=0.04, overrides={"color": "#336699"})
        self.assertEqual(plan["local"]["color"], "#336699")


class LocalEditing(IntegrationBase):
    """The commission's tests A to G through the real studio server. The image service (the fake) must never be asked to draw anything for a local change."""
    REAL = Routing.REAL

    def setUp(self):
        super().setUp()
        self.raw = encode(mug_picture(), "PNG")
        self.pixels = np.asarray(mug_picture())

    def source(self, raw=None):
        return {"file_id": self.studio.upload(raw or self.raw)["id"]}

    def stored(self, file_id):
        return (self.data / "chat-images" / f"{file_id}.png").read_bytes()

    def picture(self, version):
        status, body = self.studio.call("GET", version["url"].removeprefix("/api"), raw=True)
        self.assertEqual(status, 200)
        return Image.open(io.BytesIO(body))

    def run_edit(self, session, text, source, **options):
        status, doc = self.studio.edit(session, text, source, **options)
        self.assertIn(status, (200, 202), doc)
        return doc, self.studio.wait(session, doc["version_id"])

    def test_a_the_mug_becomes_yellow_and_nothing_else_changes(self):
        session, source = self.studio.chat(), self.source()
        before_jobs = self.jobs_posted()
        # Without a marked area the studio asks; it neither guesses nor regenerates the picture.
        status, doc = self.studio.edit(session, self.REAL, source)
        self.assertEqual((status, doc["needs"], doc["operation"]), (200, "mask", "recolor"))
        self.assertEqual(self.studio.ok("GET", f"/sessions/{session}/messages"), [])
        mask = {"data": b64(box_mask(1200, 800, MUG, margin=20))}
        doc, version = self.run_edit(session, self.REAL, source, mask=mask)
        self.assertEqual((version["state"], version["engine"], version["mode"], version["model"]), ("completed", "local", "recolor", "local"))
        self.assertEqual(self.jobs_posted(), before_jobs)                                  # the image service was not asked to draw anything
        self.assertEqual(version["size"], "1200x800")                                      # the original's own resolution
        result = self.picture(version).convert("RGB")
        self.assertEqual(result.size, (1200, 800))
        got = np.asarray(result)
        marked = np.asarray(Image.open(io.BytesIO(base64.b64decode(mask["data"]))).convert("L")) >= 128
        self.assertTrue(np.array_equal(got[~marked], self.pixels[~marked]))                 # every unmarked pixel is the original's
        for box in (FACE, SHIRT):                                                           # the people (face, hair) and the clothes stay
            region = (slice(box[1], box[3]), slice(box[0], box[2]))
            self.assertTrue(np.array_equal(got[region], self.pixels[region]))
        body = lab_of(got[MUG[1] + 30:MUG[3] - 30, MUG[0] + 30:MUG[2] - 30])
        self.assertGreater(float(body[..., 2].mean()), 30)                                  # b* well above zero: yellow
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual((states["outside_mask"], states["content"], states["mode"]), ("ok", "ok", "ok"))
        self.assertEqual(version["validation"], {"technical": "passed", "content": "measured", "engine": "local"})
        self.assertEqual(version["params"]["plan"]["local"]["color"], "#ffcc00")
        self.assertTrue(version["mask_url"])
        self.assertEqual(self.studio.call("GET", version["mask_url"].removeprefix("/api"), raw=True)[0], 200)

    def test_b_clothes_change_colour_and_face_hair_hands_and_wall_do_not(self):
        session, source = self.studio.chat(), self.source()
        _, version = self.run_edit(session, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        self.assertEqual((version["state"], version["engine"], version["validation"]["content"]), ("completed", "local", "measured"))
        got = np.asarray(self.picture(version).convert("RGB"))
        shirt = lab_of(got[SHIRT[1] + 20:SHIRT[3] - 20, SHIRT[0] + 20:SHIRT[2] - 20])
        self.assertGreater(float(shirt[..., 1].mean()), 25)                                 # red: a* positive
        keep = np.ones(got.shape[:2], dtype=bool)
        keep[SHIRT[1]:SHIRT[3], SHIRT[0]:SHIRT[2]] = False
        self.assertTrue(np.array_equal(got[keep], self.pixels[keep]))

    def test_c_an_object_is_removed_by_inpainting_and_the_result_is_composed_into_the_original(self):
        session, source = self.studio.chat(), self.source()
        mask = box_mask(1200, 800, (500, 330, 760, 620), margin=0)
        _, version = self.run_edit(session, "Entferne den Becher auf dem Tisch.", source, mask={"data": b64(mask)})
        self.assertEqual((version["state"], version["engine"], version["mode"], version["model"]), ("completed", "model", "inpaint", "moss"))
        self.assertEqual(version["size"], "1200x800")                                       # not the working copy of the service
        got = np.asarray(self.picture(version).convert("RGB"))
        marked = np.asarray(Image.open(io.BytesIO(mask)).convert("L")) >= 128
        self.assertTrue(np.array_equal(got[~marked], self.pixels[~marked]))
        self.assertGreater(float((got[marked] != self.pixels[marked]).any(axis=-1).mean()), 0.5)
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual((states["composed"], states["mask_used"]), ("ok", "ok"))
        self.assertEqual(version["validation"]["content"], "unchecked")                     # a model result: the wish itself is not measured
        self.assertEqual(version["validation"]["engine"], "model")
        self.assertTrue(version["gallery_url"])                                             # the service's own result stays reachable

    def test_d_a_global_restyle_is_a_model_run_and_says_the_content_is_not_checked(self):
        session, source = self.studio.chat(), self.source()
        _, version = self.run_edit(session, "Verwandle das Bild in eine Anime-Illustration.", source)
        self.assertEqual((version["mode"], version["engine"], version["state"]), ("img2img", "model", "completed"))
        content = next(c for c in version["checks"] if c["id"] == "content")
        self.assertEqual(content["state"], "info")
        self.assertIn("nicht automatisch geprüft", content["text"])
        self.assertEqual(version["validation"]["content"], "unchecked")

    def test_e_a_local_change_without_a_mask_never_turns_into_a_global_regeneration(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        for text, operation in ((self.REAL, "recolor"), ("Färbe das T-Shirt rot.", "recolor"), ("Entferne den Becher.", "remove"),
                                ("Mach den Becher größer.", "generic"), ("Ersetze den Becher durch eine Vase.", "replace")):
            status, doc = self.studio.edit(session, text, source)
            self.assertEqual((status, doc["needs"], doc["operation"]), (200, "mask", operation), text)
        self.assertEqual(self.jobs_posted(), before)
        self.assertEqual(self.studio.ok("GET", f"/sessions/{session}/messages"), [])
        self.assertEqual(self.studio.versions(session), [])
        # Only an explicit choice runs it on the whole picture, and the result says what that cost.
        _, version = self.run_edit(session, self.REAL, source, scope="global")
        self.assertEqual((version["mode"], version["engine"]), ("img2img", "model"))
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual(states["global_run"], "warn")
        self.assertEqual(version["validation"], {"technical": "warnings", "content": "unchecked", "engine": "model"})

    def test_f_without_a_verified_editing_mode_the_studio_refuses_and_local_changes_still_work(self):
        for model in ("moss", "anima", "z-image", "z-image-turbo", "flux-pixel"):
            self.fake.unverify(model, "img2img", "inpaint")
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Verwandle das Bild in eine Anime-Illustration.", source)
        self.assertEqual((status, doc["error"]), (409, "no_verified_model"))
        self.assertEqual(self.jobs_posted(), before)
        self.assertEqual(self.studio.versions(session), [])
        _, version = self.run_edit(session, self.REAL, source, mask={"data": b64(box_mask(1200, 800, MUG, margin=10))})
        self.assertEqual((version["state"], version["engine"]), ("completed", "local"))      # needs no model at all
        self.fake.down = True
        _, version = self.run_edit(session, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        self.assertEqual((version["state"], version["engine"]), ("completed", "local"))      # nor the image service

    def test_g_originals_and_every_earlier_result_stay(self):
        session, source = self.studio.chat(), self.source()
        original = self.stored(source["file_id"])
        _, first = self.run_edit(session, self.REAL, source, mask={"data": b64(box_mask(1200, 800, MUG, margin=10))})
        _, second = self.run_edit(session, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        _, third = self.run_edit(session, "Drehe das Bild um 90 Grad nach rechts.", {"file_id": first["file_id"], "version_id": first["id"]})
        self.assertEqual(self.stored(source["file_id"]), original)
        by_id = {v["id"]: v for v in self.studio.versions(session)}
        self.assertEqual([by_id[v["id"]]["label"] for v in (first, second, third)], ["Variante 1", "Variante 2", "Variante 1.1"])
        root = by_id[first["parent_id"]]
        self.assertEqual((root["kind"], root["label"]), ("original", "Original"))
        self.assertEqual(self.picture(root).size, (1200, 800))
        for version in (first, second):
            self.assertEqual(self.stored(version["file_id"])[:8], b"\x89PNG\r\n\x1a\n")
            self.assertNotEqual(self.stored(version["file_id"]), original)
        self.assertEqual(self.picture(third).size, (800, 1200))                              # rotated: the first result is the source, its own result is untouched
        self.assertEqual(self.picture(first).size, (1200, 800))
        for version in (first, second, third):
            self.assertTrue(version["instruction"] and version["job_id"] and version["params"]["report"] and version["created"])

    def test_a_chat_deleted_for_good_takes_its_picture_versions_with_it(self):
        session, other = self.studio.chat(), self.studio.chat()
        source = self.source()
        _, kept = self.run_edit(other, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        _, gone = self.run_edit(session, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        self.assertTrue(self.studio.versions(session))
        entries = [{"kind": "chat", "id": session}]
        for operation in ("trash", "purge"):
            preview = self.studio.ok("POST", "/organizer/preview", {"entries": entries, "operation": operation})
            self.studio.ok("POST", f"/organizer/{operation}", {"entries": entries, "token": preview["token"]})
        with sqlite3.connect(self.data / "studio.sqlite3") as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM image_versions WHERE session_id=?", (session,)).fetchone()[0], 0)
            self.assertGreater(conn.execute("SELECT count(*) FROM image_versions WHERE session_id=?", (other,)).fetchone()[0], 0)
        self.assertEqual(self.stored(kept["file_id"])[:4], b"\x89PNG")                  # the other chat keeps its pictures
        self.assertTrue(any(v["id"] == kept["id"] for v in self.studio.versions(other)))
        self.assertNotIn(gone["id"], [v["id"] for v in self.studio.versions(other)])

    def test_the_wished_colour_comes_from_the_sentence_or_from_a_manual_choice(self):
        session, source = self.studio.chat(), self.source()
        mask = {"data": b64(box_mask(1200, 800, SHIRT))}
        before = self.jobs_posted()
        status, doc = self.studio.edit(session, "Färbe das T-Shirt.", source, mask=mask)
        self.assertEqual((status, doc["needs"]), (200, "color"))
        self.assertEqual(self.studio.versions(session), [])
        status, doc = self.studio.edit(session, "Färbe das T-Shirt.", source, mask=mask, advanced={"color": "not-a-colour"})
        self.assertEqual((status, doc["error"]), (400, "edit_advanced_invalid"))
        _, version = self.run_edit(session, "Färbe das T-Shirt.", source, mask=mask, advanced={"color": "#2244cc"})
        self.assertEqual(version["params"]["plan"]["local"]["color"], "#2244cc")
        self.assertEqual(version["validation"]["content"], "measured")
        self.assertEqual(self.jobs_posted(), before)

    def test_another_colour_repeats_the_edit_on_the_same_marked_area(self):
        session, source = self.studio.chat(), self.source()
        mask = {"data": b64(box_mask(1200, 800, MUG, margin=10))}
        _, first = self.run_edit(session, "Färbe den Becher rot.", source, mask=mask)
        before = self.jobs_posted()
        status, doc = self.studio.call("POST", "/images/edit", {"session_id": session, "request_id": uuid.uuid4().hex, "retry_of": first["id"], "advanced": {"color": "#2244cc"}})
        self.assertEqual(status, 200, doc)
        second = self.studio.wait(session, doc["version_id"])
        self.assertEqual((second["state"], second["engine"], second["parent_id"]), ("completed", "local", first["parent_id"]))
        self.assertEqual(second["params"]["plan"]["local"]["color"], "#2244cc")
        self.assertEqual(second["mask_url"] is not None and second["params"]["mask_full_id"] is not None, True)
        red, blue = (np.asarray(self.picture(v).convert("RGB")) for v in (first, second))
        self.assertGreater(float(red[MUG[1] + 60:MUG[3] - 60, MUG[0] + 60:MUG[2] - 60, 0].mean()), float(blue[MUG[1] + 60:MUG[3] - 60, MUG[0] + 60:MUG[2] - 60, 0].mean()) + 30)
        self.assertGreater(float(blue[MUG[1] + 60:MUG[3] - 60, MUG[0] + 60:MUG[2] - 60, 2].mean()), float(red[MUG[1] + 60:MUG[3] - 60, MUG[0] + 60:MUG[2] - 60, 2].mean()) + 30)
        self.assertEqual(self.jobs_posted(), before)

    def test_simple_operations_need_no_model_and_no_mask(self):
        session, source = self.studio.chat(), self.source()
        before = self.jobs_posted()
        results = {}
        for text, size in (("Drehe das Bild um 90 Grad nach rechts.", (800, 1200)), ("Spiegele das Bild.", (1200, 800)), ("Skaliere das Bild auf 50 %.", (600, 400)),
                           ("Schneide das Bild auf 1:1 zu.", (800, 800)), ("Verkleinere das Bild auf 400 Pixel Breite.", (400, 267))):
            _, version = self.run_edit(session, text, source)
            self.assertEqual((version["state"], version["engine"], version["model"]), ("completed", "local", "local"), text)
            self.assertEqual(self.picture(version).size, size, text)
            self.assertEqual(version["validation"]["content"], "measured")
            results[text] = version
        self.assertEqual(self.jobs_posted(), before)
        flipped = np.asarray(self.picture(results["Spiegele das Bild."]).convert("RGB"))
        self.assertTrue(np.array_equal(flipped, self.pixels[:, ::-1]))
        status, doc = self.studio.edit(session, "Drehe das Bild.", source)
        self.assertEqual((status, doc["error"]), (422, "transform_unclear"))                 # how far? asked, not guessed
        status, doc = self.studio.edit(session, "Schneide das Bild zu.", source)
        self.assertEqual((status, doc["needs"], doc["purpose"]), (200, "mask", "crop"))

    def test_a_cut_out_is_a_real_alpha_channel_and_needs_the_subject_marked(self):
        session, source = self.studio.chat(), self.source()
        status, doc = self.studio.edit(session, "Mach den Hintergrund transparent.", source)
        self.assertEqual((status, doc["needs"], doc["purpose"]), (200, "mask", "keep"))
        mask = box_mask(1200, 800, MUG)
        _, version = self.run_edit(session, "Mach den Hintergrund transparent.", source, mask={"data": b64(mask)})
        self.assertEqual((version["state"], version["engine"], version["mode"]), ("completed", "local", "cutout"))
        result = self.picture(version)
        self.assertEqual(result.mode, "RGBA")
        alpha = np.asarray(result)[..., 3]
        marked = np.asarray(Image.open(io.BytesIO(mask)).convert("L")) >= 128
        self.assertEqual((int(alpha[~marked].max()), int(alpha[MUG[1] + 100, MUG[0] + 100])), (0, 255))
        self.assertTrue(all(c["state"] == "ok" for c in version["checks"] if c["id"] in ("outside_mask", "colour")))

    def test_the_task_list_shows_a_local_edit_with_its_real_state(self):
        session, source = self.studio.chat(), self.source()
        doc, version = self.run_edit(session, "Färbe das T-Shirt rot.", source, mask={"data": b64(box_mask(1200, 800, SHIRT))})
        task = next(t for t in self.studio.ok("GET", "/tasks")["tasks"] if t["id"] == doc["id"])
        self.assertEqual((task["type"], task["status"], task["model"]), ("image", "completed", "local"))

    def test_a_retry_with_the_same_request_id_does_not_edit_twice(self):
        session, source = self.studio.chat(), self.source()
        body = {"session_id": session, "request_id": uuid.uuid4().hex, "text": "Färbe das T-Shirt rot.", "source": source, "mask": {"data": b64(box_mask(1200, 800, SHIRT))}}
        first, second = self.studio.call("POST", "/images/edit", body), self.studio.call("POST", "/images/edit", body)
        self.assertEqual((first[0], second[0]), (200, 200))
        self.assertEqual(first[1]["version_id"], second[1]["version_id"])
        self.assertEqual(len([v for v in self.studio.versions(session) if v["kind"] == "edit"]), 1)

if __name__ == "__main__":
    if len(sys.argv) == 5 and sys.argv[1] == "--serve":
        serve(int(sys.argv[2]), sys.argv[3], sys.argv[4])
    elif len(sys.argv) == 3 and sys.argv[1] == "--serve-fixture":
        directory = tempfile.mkdtemp(prefix="imageedit-fixture-")
        Path(directory, "gpu_free").touch()
        port = int(sys.argv[2])
        fake = FakeAtelier(delay=0.6, port=port + 1, flag=Path(directory, "gpu_free"))     # control: POST <port+1>/__test/<command>
        serve(port, directory, fake.url)
    else:
        unittest.main()
