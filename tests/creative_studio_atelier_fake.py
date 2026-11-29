"""A stand-in for the local image service (atelier) that follows its real Studio API contract closely enough to test editing.

It mirrors what ``src/studio_service.py`` of the image service does for uploads and editing jobs:

* ``POST /studio/api/uploads``      decodes PNG/JPEG/WebP, applies the EXIF orientation, stores an RGB PNG (no metadata).
* ``GET  /studio/api/catalog``      models with ``installed`` / ``modes`` / ``verified_modes`` / ``sizes`` / ``edit``, presets, recipes.
* ``POST /studio/api/jobs``         the same checks as ``Studio.prepare``: unknown settings, editing mode not verified, mask and
                                    reference of equal size, empty mask, sizes, negative prompts, ``Idempotency-Key``.
* ``GET  /studio/api/jobs/<id>``    queued -> loading -> generating -> completed over ``delay`` seconds, or failed.
* ``GET  /studio/api/files/<id>``   uploads and results, ``GET /studio/api/gallery[/<id>]``.
* inpaint results keep the original pixels outside the (inward-feathered) mask, exactly like ``Studio.save_result``.

Markers in a prompt steer one job: ``{{fail}}`` fails it, ``{{slow}}`` takes 6 s, ``{{same}}`` returns the template unchanged,
``{{leak}}`` damages pixels outside the mask (to prove the check notices).
The test can also switch the service: ``busy``, ``down`` (connection refused style 503), ``restart()`` (running jobs fail like after a real restart).
It is test code: it makes no claim about picture quality.
"""
import base64
import hashlib
import io
import json
import re
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps, ImageEnhance

ID = re.compile(r"[a-f0-9]{32}")
PRESETS = [("none", "Custom style", "", ""), ("anime", "Anime · cel shading", "anime illustration, clean lineart, cel shading", "photorealistic, 3d render"),
           ("photo", "Natural photograph", "natural documentary photograph, soft daylight", ""),
           ("comic", "Western comic", "western comic book illustration, bold ink outlines", ""),
           ("voxel", "Voxel art", "voxel art, visible cubic blocks", "")]


def default_models():
    def model(identifier, name, strength, negative=True, verified=("img2img", "inpaint"), installed=True, sizes=()):
        return {"id": identifier, "name": name, "installed": installed, "loaded": False, "modes": ["text", "img2img", "inpaint"],
                "verified_modes": ["text", *verified], "sizes": list(sizes), "edit": {"strength": strength}, "negative": negative,
                "steps": 20, "license": "Apache-2.0"}
    return [model("moss", "MOSS SFT", 0.75, sizes=("1152x768", "768x1152", "1024x576")),
            model("anima", "Anima Aesthetic · 1.1", 0.65),
            model("z-image", "Z-Image", 0.7),
            model("z-image-turbo", "Z-Image Turbo", 0.55, negative=False),
            model("flux-pixel", "FLUX.2-klein · Pixel Art", 0.8)]


class FakeAtelier:
    def __init__(self, delay=0.5, port=0, flag=None):
        self.delay = delay
        self.flag = flag                      # the file that tells the studio's GPU check that the GPU is free
        self.lock = threading.RLock()
        self.uploads, self.images, self.jobs, self.calls = {}, {}, {}, []
        self.models = default_models()
        self.models[0]["loaded"] = True
        self.busy = self.down = False
        self.generation = 0
        handler = self._handler()
        self.server = ThreadingHTTPServer(("127.0.0.1", port), handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    # ---- test controls -------------------------------------------------------------------------------------------
    def model(self, identifier):
        return next(item for item in self.models if item["id"] == identifier)

    def unverify(self, identifier, *modes):
        item = self.model(identifier)
        item["verified_modes"] = [mode for mode in item["verified_modes"] if mode not in modes]

    def restart(self):
        """What a service restart does to running jobs in the real service."""
        with self.lock:
            for job in self.jobs.values():
                if job["status"] in ("queued", "loading", "generating"):
                    job.update(status="failed", error="The service stopped. The job was not restarted.")

    def posted(self, path):
        return [call for call in self.calls if call[0] == "POST" and call[1] == path]

    # ---- the contract ----------------------------------------------------------------------------------------------
    def upload(self, body):
        try:
            raw = base64.b64decode(body["data"], validate=True)
            with Image.open(io.BytesIO(raw)) as image:
                if image.format not in ("PNG", "JPEG", "WEBP") or image.width * image.height > 16_000_000:
                    raise ValueError
                image.load()
                canonical = ImageOps.exif_transpose(image).convert("RGB")
        except (KeyError, ValueError, TypeError, OSError):
            return 400, {"error": {"message": "Invalid image. Use PNG, JPEG or WebP up to 16 megapixels."}}
        out = io.BytesIO()
        canonical.save(out, format="PNG")
        identifier = uuid.uuid4().hex
        self.uploads[identifier] = {"id": identifier, "size": list(canonical.size), "created": time.time(), "png": out.getvalue()}
        return 201, {k: v for k, v in self.uploads[identifier].items() if k != "png"}

    def prepare(self, body):
        allowed = {"model", "prompt", "size", "seed", "steps", "cfg_scale", "sampler", "negative_prompt", "mode", "image_id", "mask_id", "strength", "feather", "preset"}
        if set(body) - allowed:
            return 400, "Unknown job settings: " + ", ".join(sorted(set(body) - allowed))
        wanted = body.get("model") or next((item["id"] for item in self.models if item["loaded"]), None)     # the loaded model, like the real service
        model = next((item for item in self.models if item["id"] == wanted), None)
        if not model:
            return 404, "Unknown model."
        if not model["installed"]:
            return 409, "Model is not installed."
        mode = body.get("mode", "text")
        if mode not in model["modes"]:
            return 400, "This model does not support the selected mode."
        if mode != "text" and mode not in model["verified_modes"]:
            return 409, "This editing mode has not been verified locally yet."
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 16000:
            return 400, "prompt must contain 1..16000 characters"
        size = body.get("size", "1024x1024")
        match = re.fullmatch(r"([0-9]{3,4})x([0-9]{3,4})", size) if isinstance(size, str) else None
        limit = 1536 if size in model["sizes"] else 1024
        if not match or any(v < 256 or v > limit or v % 64 for v in map(int, match.groups())) or int(match[1]) * int(match[2]) > 1100000:
            return 400, "size: dimensions must be multiples of 64 between 256 and 1024"
        if body.get("negative_prompt") and not model["negative"]:
            return 400, "Model does not support negative prompting"
        for key, maximum in (("strength", 1), ("feather", 32)):
            if key in body and (type(body[key]) not in (int, float) or not 0 <= body[key] <= maximum):
                return 400, "Invalid value: " + key
        if body.get("preset", "none") not in {item[0] for item in PRESETS}:
            return 400, "Unknown preset."
        request = {"model": model["id"], "prompt": prompt, "size": size, "seed": body.get("seed", 1), "steps": body.get("steps", model["steps"]),
                   "cfg_scale": 4.0, "sampler": "euler", "negative_prompt": body.get("negative_prompt", ""), "mode": mode,
                   "strength": body.get("strength", model["edit"].get("strength", 0.65)), "feather": body.get("feather", 8), "preset": body.get("preset", "none")}
        if mode != "text":
            image = self.uploads.get(body.get("image_id"))
            if not image:
                return 404, "Record not found."
            request["image_id"] = image["id"]
            if mode == "inpaint":
                mask = self.uploads.get(body.get("mask_id"))
                if not mask:
                    return 404, "Record not found."
                if mask["size"] != image["size"]:
                    return 400, "The mask and reference must have the same dimensions."
                with Image.open(io.BytesIO(mask["png"])) as opened:
                    if opened.convert("L").getextrema()[1] == 0:
                        return 400, "The mask is empty. Mark the area to edit in white."
                request["mask_id"] = mask["id"]
        return 200, request

    def submit(self, body, key):
        with self.lock:
            if key and key in self.jobs:
                if self.jobs[key].get("submission") != body:
                    return 409, {"error": "Idempotency key already belongs to a different request."}
                return 202, self.view(self.jobs[key])
            status, request = self.prepare(body)
            if status != 200:
                return status, {"error": {"message": request}}
            identifier = key or uuid.uuid4().hex
            self.jobs[identifier] = {"id": identifier, "status": "queued", "created": time.time(), "request": request, "error": None,
                                     "progress": None, "submission": body}
            threading.Thread(target=self.work, args=(identifier,), daemon=True).start()
            return 202, self.view(self.jobs[identifier])

    def view(self, job):
        return {k: v for k, v in job.items() if k != "submission"}

    def work(self, identifier):
        job = self.jobs[identifier]
        prompt = job["request"]["prompt"]
        time.sleep(0.15)
        with self.lock:
            if job["status"] != "queued":
                return
            job.update(status="loading", started=time.time())
        time.sleep(self.delay * (12 if "{{slow}}" in prompt else 0.4))
        with self.lock:
            if job["status"] != "loading":
                return
            job.update(status="generating", progress=0.4)
        time.sleep(self.delay * (12 if "{{slow}}" in prompt else 0.6))
        with self.lock:
            if job["status"] != "generating":
                return
            if "{{fail}}" in prompt:
                job.update(status="failed", error="The runtime stopped after a job error: simulated", completed=time.time())
                return
            png = self.render(job["request"])
            self.images[identifier] = {"id": identifier, "png": png, "request": job["request"], "created": time.time(), "favorite": False,
                                       "seconds": round(time.time() - job["started"], 2), "license": "Apache-2.0",
                                       "sampling": {"steps": job["request"]["steps"], "cfg": job["request"]["cfg_scale"], "sampler": job["request"]["sampler"]}}
            job.update(status="completed", image_id=identifier, progress=1, completed=time.time())

    def render(self, request):
        width, height = map(int, request["size"].split("x"))
        prompt = request["prompt"]
        if request["mode"] == "text":
            base = Image.new("RGB", (width, height), (90, 120, 160))        # a structured picture, so that an edit of it is measurable
            draw = ImageDraw.Draw(base)
            draw.rectangle((width * .1, height * .2, width * .45, height * .8), fill=(200, 80, 60))
            draw.ellipse((width * .55, height * .25, width * .9, height * .75), fill=(240, 220, 90))
        else:
            with Image.open(io.BytesIO(self.uploads[request["image_id"]]["png"])) as opened:
                source = opened.convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
            if "{{same}}" in prompt:
                base = source
            else:
                tint = Image.new("RGB", source.size, tuple(int(hashlib.sha1(prompt.encode()).hexdigest()[i:i + 2], 16) for i in (0, 2, 4)))
                base = Image.blend(ImageEnhance.Color(source).enhance(0.4), tint, min(1.0, request["strength"]) * 0.6)
        if request["mode"] == "inpaint":
            with Image.open(io.BytesIO(self.uploads[request["mask_id"]]["png"])) as opened:
                mask = opened.convert("L").resize((width, height), Image.Resampling.NEAREST)
            if request["feather"]:
                mask = ImageChops.multiply(mask, mask.filter(ImageFilter.GaussianBlur(request["feather"])))     # inward feather
            fill = Image.new("RGB", (width, height), tuple(int(hashlib.sha1(prompt.encode()).hexdigest()[i:i + 2], 16) for i in (6, 8, 10)))
            base = Image.composite(fill, source, mask)
            if "{{leak}}" in prompt:
                base.paste((255, 0, 255), (0, 0, 12, 12))
        out = io.BytesIO()
        base.save(out, format="PNG")
        return out.getvalue()

    # ---- http ------------------------------------------------------------------------------------------------------------
    def _handler(self):
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def send(self, value, status=200, content_type="application/json"):
                raw = value if isinstance(value, bytes) else json.dumps(value).encode()
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                url = urlsplit(self.path)
                parts = url.path.strip("/").split("/")
                fake.calls.append(("GET", url.path))
                if fake.down:                      # a service that is not running: the connection is dropped, nothing is answered
                    self.close_connection = True
                    return
                if parts == ["health"]:
                    return self.send({"status": "ready", "busy": fake.busy, "backend_pid": 0})
                if parts == ["studio", "api", "status"]:
                    return self.send({"ready": True, "model": "moss", "job_idempotency": True})
                if parts == ["studio", "api", "catalog"]:
                    return self.send({"models": fake.models, "presets": [{"id": i, "name": n, "suffix": s, "negative": g, "tip": ""} for i, n, s, g in PRESETS],
                                      "recipes": [{"id": "moss-comic", "name": "Comic", "model": "moss", "style": "bold comic style"},
                                                  {"id": "anima-film", "name": "Film", "model": "anima", "style": "anime film still"},
                                                  {"id": "lowpoly-retro", "name": "Low poly", "model": "moss", "style": "retro low poly game art"}],
                                      "formats": [], "samplers": ["euler"]})
                if parts == ["studio", "api", "jobs"]:
                    return self.send([fake.view(job) for job in fake.jobs.values()])
                if len(parts) == 4 and parts[:3] == ["studio", "api", "jobs"]:
                    job = fake.jobs.get(parts[3])
                    return self.send(fake.view(job)) if job else self.send({"error": "not_found"}, 404)
                if parts == ["studio", "api", "gallery"]:
                    return self.send([{k: v for k, v in item.items() if k != "png"} for item in fake.images.values()])
                if len(parts) == 4 and parts[:3] == ["studio", "api", "gallery"]:
                    item = fake.images.get(parts[3])
                    return self.send({k: v for k, v in item.items() if k != "png"}) if item else self.send({"error": "not_found"}, 404)
                if len(parts) == 4 and parts[:3] == ["studio", "api", "files"]:
                    item = fake.images.get(parts[3]) or fake.uploads.get(parts[3])
                    return self.send(item["png"], content_type="image/png") if item else self.send({"error": "not_found"}, 404)
                return self.send({"error": "not_found"}, 404)

            def control(self, command):
                """Switches of the stand-in for browser tests: down | up | busy | free | restart | unverify:<model>:<mode> | reset."""
                name, *args = command.split(":")
                if name in ("down", "up"):
                    fake.down = name == "down"
                elif name in ("busy", "free"):
                    if fake.flag:
                        (fake.flag.unlink(missing_ok=True) if name == "busy" else fake.flag.touch())
                elif name == "restart":
                    fake.restart()
                elif name == "unverify":
                    fake.unverify(args[0], *args[1:])
                elif name == "reset":
                    fake.models[:] = default_models()
                    fake.models[0]["loaded"] = True
                    fake.down = False
                    if fake.flag:
                        fake.flag.touch()
                else:
                    return self.send({"error": "unknown command"}, 404)
                return self.send({"ok": True, "calls": len(fake.calls), "jobs": len(fake.jobs), "posts": len(fake.posted("/studio/api/jobs")),
                                  "uploads": len(fake.posted("/studio/api/uploads"))})

            def do_POST(self):
                path = urlsplit(self.path).path
                if path.startswith("/__test/"):
                    return self.control(path.removeprefix("/__test/"))
                fake.calls.append(("POST", path))
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length) or b"{}")
                if fake.down:
                    self.close_connection = True
                    return
                if path == "/studio/api/uploads":
                    return self._upload(body)
                if path == "/studio/api/jobs":
                    status, doc = fake.submit(body, self.headers.get("Idempotency-Key"))
                    return self.send(doc, status)
                match = re.fullmatch(r"/studio/api/jobs/([a-f0-9]{32})/cancel", path)
                if match:
                    with fake.lock:
                        job = fake.jobs.get(match[1])
                        if not job:
                            return self.send({"error": "not_found"}, 404)
                        if job["status"] not in ("completed", "failed", "cancelled"):
                            job["status"] = "cancelled"
                        return self.send(fake.view(job))
                return self.send({"error": "not_found"}, 404)

            def _upload(self, body):
                status, doc = fake.upload(body)
                return self.send(doc, status)

        return Handler
