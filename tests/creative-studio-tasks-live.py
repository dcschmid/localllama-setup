#!/usr/bin/env python3
"""Real backend jobs through the universal task contract.

Starts the real studio server (libexec/llama-creative-studio) on a temporary database, with a small fake *image
service* behind it, and runs actual jobs: a real queued image job waits for the GPU, is submitted, reports progress
through the service, completes, survives a restart of the studio and can be cancelled. Every state is read from
``GET /api/tasks`` and ``GET /api/tasks/events``. Nothing is mocked inside the studio except the GPU check, which
the test switches by a file. The real models, the real image service and the live database are never touched.

    python3 tests/creative-studio-tasks-live.py
"""
import json
import os
import runpy
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PHASE = 3.0     # seconds the fake image service spends in each phase


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def serve(port, directory):
    """Server mode: the real studio with a fake image service. The GPU check follows the file <directory>/gpu_free."""
    jobs = {}

    class Images(BaseHTTPRequestHandler):
        def send(self, value, status=200):
            raw = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            parts = self.path.strip("/").split("/")
            if parts == ["health"]:
                return self.send({"busy": False})
            if parts == ["studio", "api", "status"]:
                return self.send({"ok": True, "job_idempotency": True})
            if parts[:3] == ["studio", "api", "jobs"] and len(parts) == 4 and parts[3] in jobs:
                job = jobs[parts[3]]
                age = time.time() - job["born"]
                if age < PHASE:
                    return self.send({"id": parts[3], "status": "loading", "request": job["request"]})
                if age < 2 * PHASE:
                    return self.send({"id": parts[3], "status": "generating", "progress": 0.5, "started": job["born"] + PHASE, "request": job["request"]})
                return self.send({"id": parts[3], "status": "completed", "progress": 1, "image_id": parts[3], "started": job["born"] + PHASE,
                                  "completed": job["born"] + 2 * PHASE, "request": job["request"]})
            return self.send({"error": "not_found"}, 404)

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            identifier = uuid.uuid4().hex
            jobs[identifier] = {"born": time.time(), "request": request}
            return self.send({"id": identifier, "status": "queued"}, 202)

        def log_message(self, *_args):
            pass

    image_server = ThreadingHTTPServer(("127.0.0.1", 0), Images)
    threading.Thread(target=image_server.serve_forever, daemon=True).start()
    dead = "http://127.0.0.1:9"
    os.environ.update(XDG_DATA_HOME=directory, XDG_CONFIG_HOME=directory, XDG_STATE_HOME=directory, CREATIVE_STUDIO_PORT=str(port),
                      CREATIVE_STUDIO_IMAGES=f"http://127.0.0.1:{image_server.server_port}", CREATIVE_STUDIO_ROUTER=dead,
                      CREATIVE_STUDIO_RESEARCH=dead, CREATIVE_STUDIO_WEB=str(ROOT / "packages/creative-studio/web/dist"))
    sys.path.insert(0, str(ROOT / "libexec"))
    backend = runpy.run_path(str(ROOT / "libexec/llama-creative-studio"))["cmd_serve"].__globals__
    flag = Path(directory) / "gpu_free"
    backend["gpu_free"] = lambda **_: (flag.exists(), "gpu_occupied")
    backend["cmd_serve"]()


class Studio:
    def __init__(self, directory):
        self.directory, self.port, self.process = directory, free_port(), None

    def start(self):
        self.process = subprocess.Popen([sys.executable, __file__, "--serve", str(self.port), self.directory],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try:
                self.get("/api/health")
                return self
            except (OSError, ValueError):
                time.sleep(0.2)
        raise RuntimeError("studio did not start")

    def stop(self):
        if self.process:
            self.process.terminate()
            self.process.wait(10)
            self.process = None

    def get(self, path):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}{path}", timeout=10) as response:
            return json.load(response)

    def post(self, path, body=None):
        request = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", json.dumps(body or {}).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)

    def task(self, identifier):
        return next((task for task in self.get("/api/tasks")["tasks"] if task["id"] == identifier), None)

    def until(self, identifier, predicate, timeout=40):
        end, seen = time.time() + timeout, []
        while time.time() < end:
            task = self.task(identifier)
            if task and (not seen or seen[-1][0] != task["status"] or seen[-1][1] != (task["progress"] or {}).get("done")):
                seen.append((task["status"], (task["progress"] or {}).get("done")))
            if task and predicate(task):
                return task, seen
            time.sleep(0.25)
        raise AssertionError(f"timeout; seen {seen}")


class LiveTasks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.studio = Studio(cls.tmp.name).start()

    @classmethod
    def tearDownClass(cls):
        cls.studio.stop()
        cls.tmp.cleanup()

    def test_1_waiting_job_progress_completion_and_restart(self):
        studio = self.studio
        job = studio.post("/api/images/generate", {"prompt": "Ein roter Kart auf einer Rennstrecke"})["job"]["id"]
        task, _ = studio.until(job, lambda t: t["status"] == "waiting_for_resources")
        self.assertEqual((task["type"], task["service"]), ("image", "image"))
        self.assertEqual(task["waiting"], {"reason": "gpu_occupied"})
        self.assertEqual(task["next"]["id"], "submit")
        self.assertIsNone(task["progress"], "no progress is invented while the job waits")
        self.assertIsNone(task["finished_at"])
        created = task["created_at"]
        self.assertAlmostEqual(created, time.time(), delta=20)

        # The overview stream delivers the same record, then heartbeats with the server clock.
        frames = []
        with urllib.request.urlopen(f"http://127.0.0.1:{studio.port}/api/tasks/events", timeout=15) as stream:
            event = None
            for raw in stream:
                line = raw.decode().strip()
                if line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    frames.append((event, json.loads(line[5:])))
                if len(frames) >= 2:
                    break
        self.assertEqual(frames[0][0], "tasks")
        self.assertIn(job, [t["id"] for t in frames[0][1]["tasks"]])
        self.assertEqual(frames[0][1]["summary"]["waiting"], 1)
        self.assertEqual(frames[1][0], "heartbeat")
        self.assertAlmostEqual(frames[1][1]["server_time"], time.time(), delta=5)
        self.assertIn(job, frames[1][1]["clocks"], "the heartbeat carries the clock values of the active jobs")

        Path(self.tmp.name, "gpu_free").touch()
        task, seen = studio.until(job, lambda t: t["status"] == "running" and t["progress"], timeout=30)
        self.assertEqual(task["progress"], {"done": 50, "total": 100, "unit": "percent"}, "the percentage comes from the image service")
        self.assertEqual(task["step"]["id"], "generate")
        order = [state for state, _ in seen]
        self.assertEqual(order[0], "waiting_for_resources")
        self.assertNotIn("failed", order)
        done, _ = studio.until(job, lambda t: t["status"] == "completed", timeout=30)
        self.assertIsNone(done["progress"])
        self.assertEqual(done["created_at"], created, "the persisted start time never moves")
        self.assertGreaterEqual(done["finished_at"] - done["created_at"], 2 * PHASE - 1)
        self.assertEqual(done["model"], None if "model" not in done else done["model"])
        runtime = done["finished_at"] - done["created_at"]

        # A restart of the studio keeps the job, its start and its end: the runtime is restored from stored data.
        studio.stop()
        studio.start()
        again = studio.task(job)
        self.assertEqual((again["status"], again["created_at"], again["finished_at"]), ("completed", created, done["finished_at"]))
        self.assertEqual(again["finished_at"] - again["created_at"], runtime)
        self.assertEqual(studio.get("/api/tasks/" + job)["id"], job)

    def test_2_cancel_a_waiting_job_once(self):
        studio = self.studio
        Path(self.tmp.name, "gpu_free").unlink(missing_ok=True)
        job = studio.post("/api/images/generate", {"prompt": "Noch ein Bild"})["job"]["id"]
        studio.until(job, lambda t: t["status"] == "waiting_for_resources")
        studio.post(f"/api/images/jobs/{job}/cancel")
        studio.post(f"/api/images/jobs/{job}/cancel")     # a second click does not create anything or fail
        task, _ = studio.until(job, lambda t: t["status"] == "cancelled")
        self.assertIsNotNone(task and task["finished_at"])
        self.assertEqual(sum(1 for t in studio.get("/api/tasks")["tasks"] if t["id"] == job), 1)
        self.assertEqual(studio.get("/api/tasks")["summary"]["active"], 0)

    def test_3_unknown_and_malformed_ids(self):
        for path in ("/api/tasks/" + "0" * 32, "/api/tasks/not-an-id"):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.studio.get(path)
            self.assertEqual(caught.exception.code, 404)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--serve":
        serve(int(sys.argv[2]), sys.argv[3])
    else:
        unittest.main()
