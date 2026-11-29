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
            ("Mach den Hintergrund transparent.", ("transparency", "transparency", "global")),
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
            ("Make the background transparent", ("transparency", "transparency", "global")),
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
        self.assertEqual(self.plan("Mach den Hintergrund transparent.")["refused"], "transparency_unavailable")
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
        self.assertEqual((states["outside_mask"], states["mask_scale"], states["mask_used"]), ("ok", "ok", "ok"))
        self.assertGreaterEqual(request["strength"], 0.9)
        self.assertEqual(request["negative_prompt"], "Transporter")
        self.assertAlmostEqual(version["params"]["plan"]["mask_share"], 0.3 * 0.4, delta=0.01)

    def test_damage_outside_the_mask_is_flagged_not_hidden(self):
        session, source = self.studio.chat(), self.source()
        mask = {"data": b64(mask_png(800, 600, [(0.6, 0.3, 0.9, 0.7)]))}
        _, version = self.run_edit(session, "Entferne die Person rechts.", source, mask=mask, advanced={"prompt": "an empty street {{leak}}"})
        states = {c["id"]: c["state"] for c in version["checks"]}
        self.assertEqual((version["state"], states["outside_mask"]), ("completed", "warn"))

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
        for text, code in (("Mach den Hintergrund transparent.", "transparency_unavailable"), ("Was ist auf dem Bild zu sehen?", "description_unavailable")):
            status, doc = self.studio.edit(session, text, source)
            self.assertEqual((status, doc["refused"]), (200, code))
        self.assertEqual(self.jobs_posted(), before)
        messages = self.studio.ok("GET", f"/sessions/{session}/messages")
        self.assertEqual([m["role"] for m in messages], ["user", "assistant", "user", "assistant"])
        self.assertIn("Alpha-Kanal", messages[1]["content"])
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
