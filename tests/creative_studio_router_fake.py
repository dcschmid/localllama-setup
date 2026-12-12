"""A stand-in for the llama.cpp router (:8080) with ``--models-max 1`` semantics, for the model-comparison tests.

It answers what the studio uses: ``/v1/models`` (state per preset), ``/models/load``, ``/models/unload``, ``/slots``, ``/tokenize``,
``/apply-template`` and ``/v1/chat/completions`` (streaming with the server's ``timings`` block, or one JSON answer). It records every
event so a test can check the order (unload before load, never two models loaded at once) and the exact request each model received.
"""
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

PROFILE_ARGS = ["--ctx-size", "262144", "--n-predict", "8192", "--parallel", "1", "--fit", "off", "--flash-attn", "on",
                "--cache-type-k", "q8_0", "--cache-type-v", "q8_0", "--batch-size", "2048", "--ubatch-size", "64", "--cpu-moe"]


class FakeRouter:
    def __init__(self, aliases, *, ctx=262144, names=None):
        self.names = names or {}           # preset id -> further names it serves (the router's `alias =`)
        self.aliases = list(aliases)
        self.state = {alias: "unloaded" for alias in self.aliases}
        self.events = []
        self.ctx = {alias: ctx for alias in self.aliases}
        self.fail = set()                  # aliases whose generation breaks mid-stream
        self.empty = set()                 # aliases that answer with nothing
        self.delay = 0.0                   # seconds per streamed chunk
        self.max_loaded = 0
        self.requests = []                 # every chat request body, in order
        self.chunks = {}                   # alias -> words streamed so far (to see that a runaway was stopped early)
        self.lock = threading.Lock()
        self.text = lambda alias, _payload: f"{alias} wrote a short story. “We should go,” she said. He did not move. The light changed twice before anyone spoke."
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def resolve(self, name):
        return next((preset for preset, more in self.names.items() if name in more), name)

    def loaded(self):
        return [alias for alias, value in self.state.items() if value == "loaded"]

    def _load(self, alias):
        alias = self.resolve(alias)
        with self.lock:
            for other in self.aliases:
                if other != alias and self.state[other] == "loaded":
                    self.state[other] = "unloaded"
                    self.events.append(("unload", other, "implicit"))
            if self.state[alias] != "loaded":
                self.state[alias] = "loaded"
                self.events.append(("load", alias))
            self.max_loaded = max(self.max_loaded, len(self.loaded()))

    def _handler(self):
        router = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):
                pass

            def send(self, obj, code=200):
                data = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def body(self):
                size = int(self.headers.get("Content-Length") or 0)
                return json.loads(self.rfile.read(size) or b"{}")

            def do_GET(self):
                url = urlsplit(self.path)
                if url.path == "/v1/models":
                    return self.send({"data": [{"id": alias, "aliases": router.names.get(alias, []),
                                                "status": {"value": router.state[alias], "args": PROFILE_ARGS}} for alias in router.aliases]})
                if url.path == "/slots":
                    alias = parse_qs(url.query).get("model", [""])[0]
                    return self.send([{"id": 0, "n_ctx": router.ctx.get(alias, 262144), "is_processing": False}])
                return self.send({"ok": True, "busy": False})

            def do_POST(self):
                body = self.body()
                path = urlsplit(self.path).path
                if path == "/models/unload":
                    with router.lock:
                        router.state[body["model"]] = "unloaded"
                        router.events.append(("unload", body["model"], "explicit"))
                    return self.send({"success": True})
                if path == "/models/load":
                    router._load(body["model"])
                    return self.send({"success": True})
                if path == "/tokenize":
                    return self.send({"tokens": list(range(max(1, len(str(body.get("content", ""))) // 4)))})
                if path == "/apply-template":
                    return self.send({"prompt": "<|turn>system\n" + "\n".join(m["content"] for m in body.get("messages", []) if m["role"] == "system") + "<turn|>\n<|turn>user\n"})
                if path == "/v1/chat/completions":
                    return self.chat(body)
                return self.send({"error": "not_found"}, 404)

            def chat(self, body):
                alias = router.resolve(body.get("model"))
                if alias not in router.state:
                    return self.send({"error": "unknown model"}, 404)
                router._load(alias)
                with router.lock:
                    router.requests.append(body)
                text = router.text(alias, body)
                if alias in router.empty:
                    text = ""
                if not body.get("stream"):
                    return self.send({"model": alias, "choices": [{"message": {"content": text}, "finish_reason": "stop"}],
                                      "usage": {"prompt_tokens": 40, "completion_tokens": max(1, len(text.split()))}})
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()

                def write(chunk):
                    line = ("data: " + (chunk if isinstance(chunk, str) else json.dumps(chunk)) + "\n\n").encode()
                    self.wfile.write(b"%x\r\n" % len(line) + line + b"\r\n")
                    self.wfile.flush()

                words = text.split(" ")
                try:
                    for index, word in enumerate(words):
                        if alias in router.fail and index == len(words) // 2:
                            self.wfile.write(b"0\r\n\r\n")
                            raise ConnectionAbortedError
                        write({"choices": [{"delta": {"content": word + ("" if index == len(words) - 1 else " ")}}]})
                        router.chunks[alias] = router.chunks.get(alias, 0) + 1
                        if router.delay:
                            time.sleep(router.delay)
                    write({"choices": [{"delta": {}, "finish_reason": "stop"}]})
                    count = max(1, len(words))
                    write({"choices": [], "usage": {"prompt_tokens": 40, "completion_tokens": count},
                           "timings": {"prompt_n": 40, "prompt_ms": 200.0, "prompt_per_second": 200.0, "predicted_n": count,
                                       "predicted_ms": count * 25.0, "predicted_per_second": 40.0}})
                    write("[DONE]")
                    self.wfile.write(b"0\r\n\r\n")
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    self.close_connection = True

        return Handler
